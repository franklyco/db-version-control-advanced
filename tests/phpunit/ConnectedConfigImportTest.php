<?php

use Dbvc\AgencyControl\Enrollment\EnrollmentService as HubEnrollment;
use Dbvc\AgencyControl\Storage\Schema as HubSchema;
use Dbvc\Connected\Adapters\DomainRegistry;
use Dbvc\Connected\Config\ConfigImportService;
use Dbvc\Connected\Preparation\ReceiptRedactor;
use Dbvc\Connected\Storage\Schema;
use Dbvc\Connected\Storage\StateStore;
use Dbvc\ConnectedProtocol\EnvironmentConfigBundle;

require_once __DIR__ . '/support/ConnectedLoopbackTrait.php';

/**
 * Environment configuration import (`dbvc-connected-config/1`): a strict,
 * capped file that onboards a connector to the hub (hub URL + a single-use
 * invitation) and carries the portable connector policy — never a site's
 * identity. Preview shows digests only for the invitation, apply is bound to
 * the previewed checksum, re-import is a no-op, and each apply leaves one audit
 * line without a secret.
 *
 * @group connected-environments
 */
class ConnectedConfigImportTest extends WP_UnitTestCase
{
    use ConnectedLoopbackTrait;

    private const HUB = 'https://hub.example';
    private const TOKEN = 'inv-0123456789abcdef0123456789abcdef0123456789abcdef';

    /**
     * @var array<int, array{0: string, 1: string}>
     */
    private $enroll_calls = [];

    /**
     * @var bool
     */
    private $use_loopback = false;

    public function set_up(): void
    {
        parent::set_up();
        add_filter('dbvc_connected_transaction_strategy', [$this, 'savepoint_strategy']);
        add_filter('dbvc_agency_control_transaction_strategy', [$this, 'savepoint_strategy']);
        add_filter('dbvc_should_export_on_option_update', '__return_false');
        add_filter('dbvc_connected_processing_delay', '__return_zero');
        add_filter('pre_http_request', [$this, 'http'], 10, 3);
        $this->enroll_calls = [];
        $this->use_loopback = false;
        $this->http_log = [];
        delete_option(Schema::OPTION_SCHEMA_VERSION);
        Schema::reset_memo();
        foreach ([DomainRegistry::OPTION_POST_DOMAINS, DomainRegistry::OPTION_POST_APPLY_DOMAINS, DomainRegistry::OPTION_POST_TYPE_META, DomainRegistry::OPTION_BRICKS_DOMAINS, ReceiptRedactor::OPTION] as $option) {
            delete_option($option);
        }
        update_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED, '0');
        update_option(DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED, '0');
        DomainRegistry::reset_observers();
    }

    public function tear_down(): void
    {
        wp_set_current_user(0);
        if (get_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED) === '1') {
            DBVC_Connected_Environments_Addon::save_settings([]);
        }
        if (get_option(DBVC_Agency_Control_Addon::OPTION_ENABLED) === '1') {
            DBVC_Agency_Control_Addon::save_settings([]);
        }
        foreach ([DomainRegistry::OPTION_POST_DOMAINS, DomainRegistry::OPTION_POST_APPLY_DOMAINS, DomainRegistry::OPTION_POST_TYPE_META, DomainRegistry::OPTION_BRICKS_DOMAINS, ReceiptRedactor::OPTION] as $option) {
            delete_option($option);
        }
        remove_filter('dbvc_connected_transaction_strategy', [$this, 'savepoint_strategy']);
        remove_filter('dbvc_agency_control_transaction_strategy', [$this, 'savepoint_strategy']);
        remove_filter('dbvc_should_export_on_option_update', '__return_false');
        remove_filter('dbvc_connected_processing_delay', '__return_zero');
        remove_filter('dbvc_connected_allow_insecure_hub', '__return_true');
        remove_filter('pre_http_request', [$this, 'http'], 10);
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

    public function http($preempt, $args, $url)
    {
        if ($this->use_loopback) {
            return $this->loopback($preempt, $args, $url);
        }
        $this->fail('Unexpected HTTP request: ' . (string) $url);
    }

    private function service(): ConfigImportService
    {
        return new ConfigImportService(function ($hub_url, $token) {
            $this->enroll_calls[] = [$hub_url, $token];

            return ['environment_id' => 'env-new', 'hub_url' => $hub_url, 'client_id' => 'client-a', 'installation_epoch' => 'enrolled-x'];
        });
    }

    /**
     * @param array<string, mixed> $overrides
     * @return array<string, mixed>
     */
    private function bundle(array $overrides = []): array
    {
        return array_replace([
            'format' => EnvironmentConfigBundle::FORMAT,
            'generated_at' => '2026-11-23T09:00:00Z',
            'label' => 'Client A setup',
            'hub' => [
                'url' => self::HUB,
                'invitation' => ['token' => self::TOKEN, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600), 'client_id' => 'client-a', 'environment_label' => 'Client A production'],
            ],
            'connector' => [
                'enabled' => true,
                'post_domains' => ['page', 'post'],
                'post_apply_domains' => ['page'],
                'bricks_domains' => ['color_palette'],
                'post_type_meta' => ['page' => ['allow' => ['hero_title'], 'create_terms' => true]],
                'receipt_values' => true,
            ],
        ], $overrides);
    }

    private function json(array $bundle): string
    {
        return (string) wp_json_encode($bundle, JSON_UNESCAPED_SLASHES);
    }

    private function enroll_locally(string $hub_url): void
    {
        DBVC_Connected_Environments_Addon::save_settings([DBVC_Connected_Environments_Addon::OPTION_ENABLED => '1']);
        $this->assertTrue((new StateStore())->record_enrollment([
            'environment_id' => 'env-existing',
            'installation_epoch' => 'enrolled-20261123-aaaaaa',
            'hub_url' => $hub_url,
            'agency_id' => 'studio',
            'client_id' => 'client-a',
            'principal' => 'dbvc-env-test',
            'secret' => 'dummy-app-password-for-tests',
            'site_url' => home_url('/'),
        ]));
    }

    private function row(array $preview, string $key): array
    {
        foreach ($preview['rows'] as $row) {
            if ($row['key'] === $key) {
                return $row;
            }
        }
        $this->fail('No preview row ' . $key);
    }

    // --- Schema -----------------------------------------------------------

    public function test_schema_accepts_a_well_formed_bundle(): void
    {
        $parsed = EnvironmentConfigBundle::parse($this->json($this->bundle()));
        $this->assertTrue($parsed['ok'], implode(' | ', $parsed['errors']));
        $this->assertSame(hash('sha256', $this->json($this->bundle())), $parsed['checksum']);
        $this->assertSame(['page', 'post'], $parsed['bundle']['connector']['post_domains']);
        $this->assertSame(['allow' => ['hero_title'], 'deny' => [], 'create_terms' => true], $parsed['bundle']['connector']['post_type_meta']['page']);
    }

    public function test_schema_rejects_unknown_fields_at_every_level(): void
    {
        $cases = [
            'top' => $this->bundle(['environment_id' => 'env-copied']),
            'hub' => $this->bundle(['hub' => ['url' => self::HUB, 'secret' => 'x']]),
            'invitation' => $this->bundle(['hub' => ['url' => self::HUB, 'invitation' => ['token' => self::TOKEN, 'password' => 'x']]]),
            'connector' => $this->bundle(['connector' => ['enabled' => true, 'hub_secret' => 'x']]),
            'type_meta' => $this->bundle(['connector' => ['post_type_meta' => ['page' => ['allow' => [], 'extra' => 1]]]]),
        ];
        foreach ($cases as $name => $bundle) {
            $parsed = EnvironmentConfigBundle::parse($this->json($bundle));
            $this->assertFalse($parsed['ok'], $name);
            $this->assertStringContainsString('Unknown field', implode(' ', $parsed['errors']), $name);
            $this->assertStringNotContainsString('dummy', implode(' ', $parsed['errors']));
        }
    }

    public function test_schema_rejects_malformed_values_and_caps(): void
    {
        $bad = [
            'format' => $this->bundle(['format' => 'dbvc-connected-config/9']),
            'slug' => $this->bundle(['connector' => ['post_domains' => ['Page']]]),
            'bool' => $this->bundle(['connector' => ['enabled' => 'yes']]),
            'token' => $this->bundle(['hub' => ['url' => self::HUB, 'invitation' => ['token' => 'short']]]),
            'url' => $this->bundle(['hub' => ['url' => 'ftp://hub.example']]),
            'gate_without_connector' => $this->bundle(['connector' => ['enabled' => false, 'apply_enabled' => true]]),
            'empty_sections' => ['format' => EnvironmentConfigBundle::FORMAT, 'generated_at' => 'now'],
            'missing_generated_at' => array_diff_key($this->bundle(), ['generated_at' => true]),
            'too_many' => $this->bundle(['connector' => ['post_domains' => array_map(static function ($i) {
                return 'type-' . $i;
            }, range(1, EnvironmentConfigBundle::MAX_LIST_ENTRIES + 1))]]),
        ];
        foreach ($bad as $name => $bundle) {
            $this->assertFalse(EnvironmentConfigBundle::parse($this->json($bundle))['ok'], $name);
        }
        $this->assertFalse(EnvironmentConfigBundle::parse(str_repeat(' ', EnvironmentConfigBundle::MAX_BYTES + 1))['ok'], 'byte cap');
        $this->assertFalse(EnvironmentConfigBundle::parse('[1,2]')['ok'], 'not an object');
        $deep = '{"format":"x","note":' . str_repeat('[', 10) . str_repeat(']', 10) . '}';
        $this->assertFalse(EnvironmentConfigBundle::parse($deep)['ok'], 'depth cap');
    }

    // --- Preview ----------------------------------------------------------

    public function test_preview_on_a_fresh_site_describes_changes_and_never_echoes_the_token(): void
    {
        $preview = $this->service()->preview($this->json($this->bundle()));
        $this->assertIsArray($preview, is_wp_error($preview) ? $preview->get_error_message() : '');
        $this->assertTrue($preview['can_apply'], implode(' ', $preview['blocking']));
        $this->assertSame('changed', $this->row($preview, 'enabled')['state']);
        $this->assertSame('new', $this->row($preview, 'post_domains')['state']);
        $this->assertSame(['page', 'post'], $this->row($preview, 'post_domains')['added']);
        $this->assertSame(ConfigImportService::ENROLL_WILL, $preview['enrollment']['state']);
        $this->assertSame(EnvironmentConfigBundle::digest(self::TOKEN), $preview['enrollment']['invitation_digest']);
        $this->assertStringNotContainsString(self::TOKEN, (string) wp_json_encode($preview), 'the invitation token never leaves in a preview');
        $this->assertSame([], $this->enroll_calls, 'preview writes nothing and enrolls nothing');
        $this->assertSame('0', get_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED));
        $this->assertFalse(get_option(DomainRegistry::OPTION_POST_DOMAINS));
    }

    public function test_preview_blocks_unknown_bricks_domain_expired_invitation_and_disabled_enrollment(): void
    {
        $unknown = $this->bundle();
        $unknown['connector']['bricks_domains'] = ['not_a_domain'];
        $this->assertFalse($this->service()->preview($this->json($unknown))['can_apply']);

        $expired = $this->bundle();
        $expired['hub']['invitation']['expires_at'] = '2020-01-01 00:00:00';
        $preview = $this->service()->preview($this->json($expired));
        $this->assertFalse($preview['can_apply']);
        $this->assertSame(ConfigImportService::ENROLL_BLOCKED_EXPIRED, $preview['enrollment']['state']);

        $disabled = $this->bundle(['connector' => ['receipt_values' => true]]);
        $preview = $this->service()->preview($this->json($disabled));
        $this->assertFalse($preview['can_apply']);
        $this->assertSame(ConfigImportService::ENROLL_BLOCKED_DISABLED, $preview['enrollment']['state']);
    }

    public function test_invalid_file_is_rejected_with_field_names_only(): void
    {
        $result = $this->service()->preview('{"format":"dbvc-connected-config/1","generated_at":"x","connector":{"enabled":true,"hub_secret":"dummy-secret-value"}}');
        $this->assertWPError($result);
        $this->assertSame('dbvc_connected_config_invalid', $result->get_error_code());
        $errors = implode(' ', (array) $result->get_error_data()['errors']);
        $this->assertStringContainsString('connector.hub_secret', $errors);
        $this->assertStringNotContainsString('dummy-secret-value', $errors);
    }

    // --- Apply ------------------------------------------------------------

    public function test_apply_requires_the_previewed_checksum(): void
    {
        $raw = $this->json($this->bundle());
        $this->assertSame('dbvc_connected_config_no_preview', $this->service()->apply($raw, '')->get_error_code());

        $other = $this->json($this->bundle(['label' => 'swapped after preview']));
        $preview = $this->service()->preview($raw);
        $swapped = $this->service()->apply($other, $preview['checksum']);
        $this->assertWPError($swapped);
        $this->assertSame('dbvc_connected_config_checksum_mismatch', $swapped->get_error_code());
        $this->assertSame([], $this->enroll_calls);
        $this->assertSame('0', get_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED), 'a refused apply writes nothing');
    }

    public function test_apply_writes_policy_enrolls_once_and_audits_without_the_token(): void
    {
        global $wpdb;

        $raw = $this->json($this->bundle());
        $preview = $this->service()->preview($raw);
        $result = $this->service()->apply($raw, $preview['checksum']);
        $this->assertIsArray($result, is_wp_error($result) ? $result->get_error_message() : '');
        $this->assertTrue($result['applied']);
        $this->assertSame([], $result['errors']);

        $this->assertSame('1', get_option(DBVC_Connected_Environments_Addon::OPTION_ENABLED));
        $this->assertSame('0', get_option(DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED), 'an absent apply_enabled leaves the gate as it was');
        $this->assertSame(['page', 'post'], get_option(DomainRegistry::OPTION_POST_DOMAINS));
        $this->assertSame(['page'], get_option(DomainRegistry::OPTION_POST_APPLY_DOMAINS));
        $this->assertSame(['color_palette'], get_option(DomainRegistry::OPTION_BRICKS_DOMAINS));
        $this->assertSame('1', get_option(ReceiptRedactor::OPTION));
        $this->assertSame(['page' => ['allow' => ['hero_title'], 'deny' => [], 'create_terms' => true]], get_option(DomainRegistry::OPTION_POST_TYPE_META));

        $this->assertSame([[self::HUB, self::TOKEN]], $this->enroll_calls);
        $this->assertTrue($result['enrollment']['ok']);
        $this->assertSame('env-new', $result['enrollment']['environment_id']);
        $this->assertStringNotContainsString(self::TOKEN, (string) wp_json_encode($result));

        $log = $wpdb->get_row($wpdb->prepare("SELECT * FROM {$wpdb->prefix}dbvc_activity_log WHERE event = %s ORDER BY id DESC LIMIT 1", ConfigImportService::ACTIVITY_EVENT), ARRAY_A);
        $this->assertIsArray($log, 'one audit line per apply');
        $this->assertSame('info', $log['severity']);
        $this->assertStringNotContainsString(self::TOKEN, (string) $log['context'] . (string) $log['message']);
        $context = json_decode((string) $log['context'], true);
        $this->assertSame(EnvironmentConfigBundle::digest(self::TOKEN), $context['enrollment']['invitation_digest']);
    }

    public function test_reimport_on_an_enrolled_site_is_a_no_op(): void
    {
        $this->enroll_locally(self::HUB);
        $first = $this->service()->apply($this->json($this->bundle()), hash('sha256', $this->json($this->bundle())));
        $this->assertIsArray($first);
        $this->assertSame(ConfigImportService::ENROLL_ALREADY, $first['enrollment']['state']);
        $this->assertSame([], $this->enroll_calls, 'an enrolled site never uses the invitation');

        $second = $this->service()->preview($this->json($this->bundle()));
        foreach ($second['rows'] as $row) {
            $this->assertSame('unchanged', $row['state'], $row['key']);
        }
        $again = $this->service()->apply($this->json($this->bundle()), $second['checksum']);
        $this->assertSame(0, $again['changed']);
        $this->assertSame([], $this->enroll_calls);
        $this->assertSame('env-existing', (new StateStore())->get()['environment_id'], 'identity untouched');
    }

    public function test_site_enrolled_with_another_hub_is_refused(): void
    {
        $this->enroll_locally('https://other-hub.example');
        $raw = $this->json($this->bundle());
        $preview = $this->service()->preview($raw);
        $this->assertFalse($preview['can_apply']);
        $this->assertSame(ConfigImportService::ENROLL_BLOCKED_OTHER_HUB, $preview['enrollment']['state']);
        $refused = $this->service()->apply($raw, $preview['checksum']);
        $this->assertSame('dbvc_connected_config_blocked', $refused->get_error_code());
        $this->assertFalse(get_option(DomainRegistry::OPTION_POST_DOMAINS), 'a blocked file writes no policy either');
    }

    public function test_failed_enrollment_keeps_policy_and_is_audited_as_warning(): void
    {
        global $wpdb;

        $service = new ConfigImportService(static function () {
            return new WP_Error('dbvc_agency_invitation_consumed', 'Invitation already used.');
        });
        $raw = $this->json($this->bundle());
        $result = $service->apply($raw, hash('sha256', $raw));
        $this->assertIsArray($result);
        $this->assertFalse($result['enrollment']['ok']);
        $this->assertSame('dbvc_agency_invitation_consumed', $result['enrollment']['error_code']);
        $this->assertSame(['page', 'post'], get_option(DomainRegistry::OPTION_POST_DOMAINS));
        $severity = $wpdb->get_var($wpdb->prepare("SELECT severity FROM {$wpdb->prefix}dbvc_activity_log WHERE event = %s ORDER BY id DESC LIMIT 1", ConfigImportService::ACTIVITY_EVENT));
        $this->assertSame('warning', $severity);
    }

    public function test_apply_gate_turns_on_only_when_the_file_says_so(): void
    {
        $bundle = $this->bundle();
        unset($bundle['hub']);
        $bundle['connector'] = ['enabled' => true, 'apply_enabled' => true];
        $raw = $this->json($bundle);
        $preview = $this->service()->preview($raw);
        $gate = $this->row($preview, 'apply_enabled');
        $this->assertTrue($gate['safety_gate']);
        $this->assertSame('changed', $gate['state']);
        $this->assertNotSame('', $gate['note']);
        $this->service()->apply($raw, $preview['checksum']);
        $this->assertSame('1', get_option(DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED));
    }

    // --- Export -----------------------------------------------------------

    public function test_export_carries_policy_but_never_identity_and_round_trips(): void
    {
        $this->enroll_locally(self::HUB);
        update_option(DomainRegistry::OPTION_POST_DOMAINS, ['page']);
        update_option(DomainRegistry::OPTION_BRICKS_DOMAINS, ['breakpoints']);
        update_option(DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED, '1');

        $export = $this->service()->export();
        $json = $export['json'];
        foreach (['env-existing', 'enrolled-20261123-aaaaaa', 'dbvc-env-test', 'dummy-app-password-for-tests', 'invitation', 'apply_enabled'] as $forbidden) {
            $this->assertStringNotContainsString($forbidden, $json);
        }
        $this->assertSame(self::HUB, $export['bundle']['hub']['url']);
        $this->assertTrue(EnvironmentConfigBundle::parse($json)['ok']);

        $with_gate = $this->service()->export(['include_apply_enabled' => true]);
        $this->assertTrue($with_gate['bundle']['connector']['apply_enabled']);

        $preview = $this->service()->preview($json);
        foreach ($preview['rows'] as $row) {
            $this->assertSame('unchanged', $row['state'], $row['key']);
        }
    }

    // --- End to end: hub invitation → setup file → connector import -------

    public function test_end_to_end_enrollment_through_the_hub_with_a_fresh_identity(): void
    {
        $this->use_loopback = true;
        add_filter('dbvc_connected_allow_insecure_hub', '__return_true');
        add_filter('wp_is_application_passwords_available', '__return_true');
        add_filter('application_password_is_api_request', '__return_true');
        delete_option(HubSchema::OPTION_SCHEMA_VERSION);
        HubSchema::reset_memo();
        DBVC_Agency_Control_Addon::save_settings([DBVC_Agency_Control_Addon::OPTION_ENABLED => '1']);
        $GLOBALS['wp_rest_server'] = null;
        rest_get_server();
        $invite = (new HubEnrollment())->invite(['client_id' => 'client-a', 'environment_label' => 'Client A production']);
        $this->assertIsArray($invite);

        $bundle = $this->bundle();
        $bundle['hub'] = ['url' => 'http://hub.test', 'invitation' => ['token' => $invite['token'], 'expires_at' => $invite['expires_at'], 'client_id' => 'client-a']];
        $bundle['connector'] = ['enabled' => true, 'post_domains' => ['page']];
        $raw = $this->json($bundle);
        $service = new ConfigImportService();
        $preview = $service->preview($raw);
        $this->assertTrue($preview['can_apply'], implode(' ', $preview['blocking']));
        $result = $service->apply($raw, $preview['checksum']);
        $this->assertTrue($result['enrollment']['ok'], (string) ($result['enrollment']['error'] ?? ''));

        $state = (new StateStore())->get();
        $this->assertSame(StateStore::ENROLLMENT_ENROLLED, $state['enrollment_state']);
        $this->assertStringStartsWith('enrolled-', $state['installation_epoch'], 'the hub minted this site its own epoch');
        $this->assertTrue($state['has_hub_secret']);

        // The same file again: the invitation is consumed, but the site is already enrolled, so nothing is attempted.
        $again = $service->preview($raw);
        $this->assertSame(ConfigImportService::ENROLL_ALREADY, $again['enrollment']['state']);
    }

    // --- REST -------------------------------------------------------------

    public function test_rest_routes_need_the_connector_gate_and_manage_options(): void
    {
        $bundle = $this->bundle();
        unset($bundle['hub']);
        $raw = $this->json($bundle);

        // Connector off: like every connected route, the config routes do not exist.
        $GLOBALS['wp_rest_server'] = null;
        rest_get_server();
        wp_set_current_user(self::factory()->user->create(['role' => 'administrator']));
        $this->assertSame(404, $this->rest('GET', 'connected-admin/config')->get_status());

        DBVC_Connected_Environments_Addon::save_settings([DBVC_Connected_Environments_Addon::OPTION_ENABLED => '1']);
        $GLOBALS['wp_rest_server'] = null;
        rest_get_server();

        wp_set_current_user(self::factory()->user->create(['role' => 'editor']));
        $this->assertSame(403, $this->rest('POST', 'connected-admin/config/preview', ['bundle' => $raw])->get_status());

        wp_set_current_user(self::factory()->user->create(['role' => 'administrator']));
        $inventory = $this->rest('GET', 'connected-admin/config');
        $this->assertSame(200, $inventory->get_status(), wp_json_encode($inventory->get_data()));
        $this->assertTrue($inventory->get_data()['connector']['enabled']);
        $this->assertFalse($inventory->get_data()['enrollment']['enrolled']);

        $preview = $this->rest('POST', 'connected-admin/config/preview', ['bundle' => $raw]);
        $this->assertSame(200, $preview->get_status(), wp_json_encode($preview->get_data()));
        $checksum = $preview->get_data()['checksum'];

        $this->assertSame(409, $this->rest('POST', 'connected-admin/config/apply', ['bundle' => $raw, 'checksum' => str_repeat('0', 64)])->get_status());
        $applied = $this->rest('POST', 'connected-admin/config/apply', ['bundle' => $raw, 'checksum' => $checksum]);
        $this->assertSame(200, $applied->get_status(), wp_json_encode($applied->get_data()));
        $this->assertSame(['page', 'post'], get_option(DomainRegistry::OPTION_POST_DOMAINS));

        $export = $this->rest('GET', 'connected-admin/config/export');
        $this->assertSame(200, $export->get_status());
        $this->assertTrue(EnvironmentConfigBundle::parse($export->get_data()['json'])['ok']);

        $this->assertSame(400, $this->rest('POST', 'connected-admin/config/preview', ['bundle' => '{"format":"nope"}'])->get_status());
    }

    private function rest(string $method, string $route, ?array $body = null): WP_REST_Response
    {
        $request = new WP_REST_Request($method, '/dbvc/v1/' . $route);
        if ($body !== null) {
            $request->set_header('Content-Type', 'application/json');
            $request->set_body((string) wp_json_encode($body));
        }

        return rest_do_request($request);
    }
}
