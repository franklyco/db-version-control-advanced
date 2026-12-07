<?php

use Dbvc\AgencyControl\Enrollment\EnrollmentService as HubEnrollment;
use Dbvc\AgencyControl\Enrollment\SetupFileService;
use Dbvc\AgencyControl\Storage\InvitationStore;
use Dbvc\AgencyControl\Storage\Schema as HubSchema;
use Dbvc\Connected\Adapters\DomainRegistry;
use Dbvc\Connected\Config\ConfigImportService;
use Dbvc\Connected\Storage\Schema;
use Dbvc\Connected\Storage\StateStore;
use Dbvc\ConnectedProtocol\EnvironmentConfigBundle;

require_once __DIR__ . '/support/ConnectedLoopbackTrait.php';

/**
 * Hub half of the environment configuration import: Invite → setup file
 * (one single-use invitation + this hub's URL + an optional connector policy
 * exported from a configured site), and revoking an unused invitation. The
 * file round-trips through the connector importer and enrolls a fresh
 * identity; a revoked or used invitation cannot enroll.
 *
 * @group connected-environments
 */
class ConnectedSetupFileTest extends WP_UnitTestCase
{
    use ConnectedLoopbackTrait;

    public function set_up(): void
    {
        parent::set_up();
        add_filter('dbvc_connected_transaction_strategy', [$this, 'savepoint_strategy']);
        add_filter('dbvc_agency_control_transaction_strategy', [$this, 'savepoint_strategy']);
        add_filter('dbvc_should_export_on_option_update', '__return_false');
        add_filter('dbvc_connected_processing_delay', '__return_zero');
        add_filter('dbvc_connected_allow_insecure_hub', '__return_true');
        add_filter('wp_is_application_passwords_available', '__return_true');
        add_filter('application_password_is_api_request', '__return_true');
        add_filter('pre_http_request', [$this, 'loopback'], 10, 3);
        $this->http_log = [];
        delete_option(Schema::OPTION_SCHEMA_VERSION);
        delete_option(HubSchema::OPTION_SCHEMA_VERSION);
        Schema::reset_memo();
        HubSchema::reset_memo();
        foreach ([DomainRegistry::OPTION_POST_DOMAINS, DomainRegistry::OPTION_BRICKS_DOMAINS] as $option) {
            delete_option($option);
        }
        update_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED, '0');
        DBVC_Agency_Control_Addon::save_settings([DBVC_Agency_Control_Addon::OPTION_ENABLED => '1']);
        $GLOBALS['wp_rest_server'] = null;
        rest_get_server();
    }

    public function tear_down(): void
    {
        wp_set_current_user(0);
        if (get_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED) === '1') {
            DBVC_Connected_Environments_Addon::save_settings([]);
        }
        DBVC_Agency_Control_Addon::save_settings([]);
        foreach ([DomainRegistry::OPTION_POST_DOMAINS, DomainRegistry::OPTION_BRICKS_DOMAINS] as $option) {
            delete_option($option);
        }
        foreach (['dbvc_connected_transaction_strategy', 'dbvc_agency_control_transaction_strategy'] as $hook) {
            remove_filter($hook, [$this, 'savepoint_strategy']);
        }
        remove_filter('dbvc_should_export_on_option_update', '__return_false');
        remove_filter('dbvc_connected_processing_delay', '__return_zero');
        remove_filter('dbvc_connected_allow_insecure_hub', '__return_true');
        remove_filter('pre_http_request', [$this, 'loopback'], 10);
        Schema::reset_memo();
        HubSchema::reset_memo();
        DomainRegistry::reset_observers();
        $GLOBALS['wp_rest_server'] = null;
        parent::tear_down();
    }

    public function savepoint_strategy(): string
    {
        return 'savepoint';
    }

    private function policy(): string
    {
        return (string) wp_json_encode([
            'format' => EnvironmentConfigBundle::FORMAT,
            'generated_at' => '2026-11-23T09:00:00Z',
            'hub' => ['url' => 'https://some-other-hub.example'],
            'connector' => ['enabled' => true, 'post_domains' => ['page'], 'bricks_domains' => ['color_palette']],
        ]);
    }

    private function open_invitations(): int
    {
        global $wpdb;

        return (int) $wpdb->get_var('SELECT COUNT(*) FROM ' . HubSchema::table('invitations') . ' WHERE consumed_at IS NULL');
    }

    public function test_setup_file_carries_this_hub_one_invitation_and_the_policy_connector_section(): void
    {
        $created = (new SetupFileService())->create(['client_id' => 'client-a', 'environment_label' => 'Client A production'], $this->policy());
        $this->assertIsArray($created, is_wp_error($created) ? $created->get_error_message() : '');

        $parsed = EnvironmentConfigBundle::parse($created['json']);
        $this->assertTrue($parsed['ok'], implode(' | ', $parsed['errors']));
        $bundle = $parsed['bundle'];
        $this->assertSame(untrailingslashit(home_url('/')), $bundle['hub']['url'], "this hub's URL replaces the policy's");
        $this->assertSame('client-a', $bundle['hub']['invitation']['client_id']);
        $this->assertSame(['page'], $bundle['connector']['post_domains']);
        $this->assertSame(['color_palette'], $bundle['connector']['bricks_domains']);
        $this->assertSame(EnvironmentConfigBundle::digest($bundle['hub']['invitation']['token']), $created['invitation_digest']);

        $row = (new InvitationStore())->find($created['invitation_id']);
        $this->assertNull($row['consumed_at']);
        $this->assertArrayNotHasKey('token_hash', $row, 'find() never returns the token hash');
        $ttl = strtotime($row['expires_at'] . ' UTC') - time();
        $this->assertGreaterThan(SetupFileService::DEFAULT_TTL_SECONDS - 120, $ttl, 'setup files default to a 24h invitation');
    }

    public function test_invalid_policy_creates_no_invitation(): void
    {
        $before = $this->open_invitations();
        foreach (['{"format":"nope"}', (string) wp_json_encode(['format' => EnvironmentConfigBundle::FORMAT, 'generated_at' => 'x', 'connector' => ['enabled' => false]]), (string) wp_json_encode(['format' => EnvironmentConfigBundle::FORMAT, 'generated_at' => 'x', 'hub' => ['url' => 'https://h.example']])] as $policy) {
            $this->assertWPError((new SetupFileService())->create(['client_id' => 'client-a'], $policy));
        }
        $this->assertSame($before, $this->open_invitations(), 'a refused policy never leaves an orphan invitation');
    }

    public function test_setup_file_enrolls_a_new_site_through_the_importer(): void
    {
        $created = (new SetupFileService())->create(['client_id' => 'client-a', 'environment_label' => 'Client A production'], $this->policy());
        // The loopback dispatches on ?rest_route=, which the test hub's home_url carries.
        $service = new ConfigImportService();
        $preview = $service->preview($created['json']);
        $this->assertTrue($preview['can_apply'], implode(' ', $preview['blocking']));
        $this->assertSame(ConfigImportService::ENROLL_WILL, $preview['enrollment']['state']);
        $result = $service->apply($created['json'], $preview['checksum']);
        $this->assertTrue($result['enrollment']['ok'], (string) ($result['enrollment']['error'] ?? ''));
        $this->assertSame(['page'], get_option(DomainRegistry::OPTION_POST_DOMAINS));

        $state = (new StateStore())->get();
        $this->assertSame(StateStore::ENROLLMENT_ENROLLED, $state['enrollment_state']);
        $this->assertNotNull((new InvitationStore())->find($created['invitation_id'])['consumed_at']);

        // A used invitation cannot be revoked (revoke the environment instead).
        $revoke = (new HubEnrollment())->revoke_invitation($created['invitation_id']);
        $this->assertSame('dbvc_agency_invitation_consumed', $revoke->get_error_code());
    }

    public function test_revoked_invitation_cannot_enroll_and_revoke_is_idempotent(): void
    {
        $created = (new SetupFileService())->create(['client_id' => 'client-a'], '');
        $this->assertSame(['enabled' => true], EnvironmentConfigBundle::parse($created['json'])['bundle']['connector']);

        $hub = new HubEnrollment();
        $this->assertSame('revoked', $hub->revoke_invitation($created['invitation_id'])['state']);
        $this->assertSame('expired', $hub->revoke_invitation($created['invitation_id'])['state']);
        $this->assertSame('dbvc_agency_invitation_not_found', $hub->revoke_invitation(999999)->get_error_code());

        $token = EnvironmentConfigBundle::parse($created['json'])['bundle']['hub']['invitation']['token'];
        $exchange = $hub->exchange(['token' => $token, 'environment_id' => 'env-x', 'protocol_versions' => [\Dbvc\ConnectedProtocol\Protocol::PROTOCOL_VERSION]]);
        $this->assertSame('dbvc_agency_invitation_expired', $exchange->get_error_code());
    }

    public function test_rest_setup_file_and_revoke_routes(): void
    {
        wp_set_current_user(self::factory()->user->create(['role' => 'editor']));
        $this->assertSame(403, $this->rest('agency/setup-file', ['client' => 'client-a'])->get_status());

        wp_set_current_user(self::factory()->user->create(['role' => 'administrator']));
        $response = $this->rest('agency/setup-file', ['client' => 'client-a', 'label' => 'Client A', 'policy' => $this->policy()]);
        $this->assertSame(200, $response->get_status(), wp_json_encode($response->get_data()));
        $data = $response->get_data();
        $this->assertTrue(EnvironmentConfigBundle::parse($data['json'])['ok']);
        $this->assertStringEndsWith('.json', $data['filename']);

        $this->assertSame(400, $this->rest('agency/setup-file', ['client' => 'client-a', 'policy_file' => '/etc/hosts'])->get_status(), 'a server path is CLI-only');
        $bad = $this->rest('agency/setup-file', ['client' => 'client-a', 'policy' => '{"format":"nope"}']);
        $this->assertSame(400, $bad->get_status());

        $revoked = $this->rest('agency/invitation-revoke', ['invitation' => $data['invitation_id']]);
        $this->assertSame(200, $revoked->get_status(), wp_json_encode($revoked->get_data()));
        $this->assertSame('revoked', $revoked->get_data()['state']);
        $list = rest_do_request(new WP_REST_Request('GET', '/dbvc/v1/agency/invitations'))->get_data();
        $this->assertStringNotContainsString('inv-', (string) wp_json_encode($list), 'invitation listings never carry a token');
    }

    private function rest(string $route, array $body): WP_REST_Response
    {
        $request = new WP_REST_Request('POST', '/dbvc/v1/' . $route);
        $request->set_header('Content-Type', 'application/json');
        $request->set_body((string) wp_json_encode($body));

        return rest_do_request($request);
    }
}
