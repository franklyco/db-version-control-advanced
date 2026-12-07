<?php

namespace Dbvc\Connected\Config;

use Dbvc\Connected\Adapters\DomainRegistry;
use Dbvc\Connected\Enrollment\EnrollmentService;
use Dbvc\Connected\Preparation\ReceiptRedactor;
use Dbvc\Connected\Storage\Schema;
use Dbvc\Connected\Storage\StateStore;
use Dbvc\Connected\Transport\HubClient;
use Dbvc\ConnectedProtocol\EnvironmentConfigBundle;

/**
 * Import / export of the environment configuration bundle on a connector
 * (see {@see EnvironmentConfigBundle} for the file shape and what it may carry).
 *
 * - {@see inventory()}  what this site is configured with now (no secrets).
 * - {@see export()}     this site's portable policy as a bundle (never identity).
 * - {@see preview()}    validate a file and describe, row by row, what applying
 *                       it would change; the invitation token is shown as a
 *                       short digest only.
 * - {@see apply()}      re-validate, refuse unless the bytes match the previewed
 *                       checksum (hash_equals), write the policy, then enroll
 *                       with the invitation when this site is not enrolled yet.
 *
 * Re-importing the same file is a no-op: unchanged rows are not written and an
 * already-enrolled site never uses the invitation. Each apply leaves one audit
 * line in the DBVC activity log (names, states and digests; never a value).
 */
final class ConfigImportService
{
    public const STATE_NEW = 'new';
    public const STATE_UNCHANGED = 'unchanged';
    public const STATE_CHANGED = 'changed';
    public const STATE_CLEARED = 'cleared';

    public const ENROLL_WILL = 'will_enroll';
    public const ENROLL_ALREADY = 'already_enrolled';
    public const ENROLL_NO_INVITATION = 'no_invitation';
    public const ENROLL_OTHER_HUB = 'other_hub';
    public const ENROLL_BLOCKED_OTHER_HUB = 'blocked_other_hub';
    public const ENROLL_BLOCKED_DISABLED = 'blocked_disabled';
    public const ENROLL_BLOCKED_EXPIRED = 'blocked_expired';

    public const ACTIVITY_EVENT = 'connected_config_import';

    /**
     * @var callable(string, string): (array<string, mixed>|\WP_Error)
     */
    private $enroll;

    /**
     * @param callable|null $enroll Exchange seam (tests); defaults to the real enrollment.
     */
    public function __construct(?callable $enroll = null)
    {
        $this->enroll = $enroll ?: static function ($hub_url, $token) {
            return (new EnrollmentService())->exchange($hub_url, $token);
        };
    }

    /**
     * Current portable configuration and enrollment summary. Never a secret.
     *
     * @return array<string, mixed>
     */
    public function inventory()
    {
        $state = $this->state();

        return [
            'format' => EnvironmentConfigBundle::FORMAT,
            'gate' => class_exists('DBVC_Connected_Environments_Addon') ? \DBVC_Connected_Environments_Addon::get_gate_state() : 'unavailable',
            'connector' => $this->current_policy(),
            'enrollment' => [
                'enrolled' => $this->is_enrolled($state),
                'enrollment_state' => is_array($state) ? (string) $state['enrollment_state'] : StateStore::ENROLLMENT_UNINITIALIZED,
                'hub_url' => is_array($state) ? (string) $state['hub_url'] : '',
                'environment_id' => is_array($state) ? (string) $state['environment_id'] : '',
                'client_id' => is_array($state) ? (string) $state['hub_client_id'] : '',
                'connection_state' => is_array($state) ? (string) $state['connection_state'] : StateStore::CONNECTION_DISCONNECTED,
                'has_hub_secret' => is_array($state) && ! empty($state['has_hub_secret']),
            ],
            'bricks_domain_catalog' => array_keys(DomainRegistry::bricks_domain_catalog()),
            'warnings' => $this->warnings(),
            'limits' => [
                'max_bytes' => EnvironmentConfigBundle::MAX_BYTES,
                'max_list_entries' => EnvironmentConfigBundle::MAX_LIST_ENTRIES,
            ],
        ];
    }

    /**
     * This site's portable policy as a bundle. Carries the hub URL when the site
     * is enrolled, but never an invitation, identity or credential.
     * `apply_enabled` is left out unless asked for, so importing the file
     * elsewhere leaves that site's apply gate as it is.
     *
     * @param array<string, mixed> $args include_apply_enabled (bool), label (string)
     * @return array{bundle: array<string, mixed>, json: string, filename: string}
     */
    public function export(array $args = [])
    {
        $policy = $this->current_policy();
        $connector = [
            'enabled' => $policy['enabled'],
            'post_domains' => $policy['post_domains'],
            'post_apply_domains' => $policy['post_apply_domains'],
            'bricks_domains' => $policy['bricks_domains'],
            'post_type_meta' => $policy['post_type_meta'],
            'receipt_values' => $policy['receipt_values'],
        ];
        if (! empty($args['include_apply_enabled'])) {
            $connector['apply_enabled'] = $policy['apply_enabled'];
        }

        $host = (string) wp_parse_url(home_url('/'), PHP_URL_HOST);
        $bundle = [
            'format' => EnvironmentConfigBundle::FORMAT,
            'generated_at' => gmdate('Y-m-d\TH:i:s\Z'),
            'generated_by' => $host,
            'label' => isset($args['label']) && trim((string) $args['label']) !== ''
                ? sanitize_text_field((string) $args['label'])
                : 'Connected Environments policy from ' . $host,
        ];
        $state = $this->state();
        if ($this->is_enrolled($state) && (string) $state['hub_url'] !== '') {
            $bundle['hub'] = ['url' => (string) $state['hub_url']];
        }
        $bundle['connector'] = $connector;

        return [
            'bundle' => $bundle,
            'json' => EnvironmentConfigBundle::encode($bundle),
            'filename' => 'dbvc-connected-config-' . sanitize_file_name($host !== '' ? $host : 'site') . '-' . gmdate('Ymd') . '.json',
        ];
    }

    /**
     * Validate a file and describe what applying it would change.
     *
     * @param string $raw Raw file bytes.
     * @return array<string, mixed>|\WP_Error
     */
    public function preview($raw)
    {
        $parsed = EnvironmentConfigBundle::parse($raw);
        if (! $parsed['ok']) {
            return new \WP_Error('dbvc_connected_config_invalid', 'This is not a valid environment configuration file. Nothing was imported.', ['status' => 400, 'errors' => $parsed['errors']]);
        }

        return $this->describe($parsed);
    }

    /**
     * Apply a file whose bytes match the previewed checksum.
     *
     * @param string $raw
     * @param string $expected_checksum
     * @return array<string, mixed>|\WP_Error
     */
    public function apply($raw, $expected_checksum)
    {
        $expected_checksum = trim((string) $expected_checksum);
        if ($expected_checksum === '') {
            return new \WP_Error('dbvc_connected_config_no_preview', 'Preview the file before applying it.', ['status' => 400]);
        }
        $parsed = EnvironmentConfigBundle::parse($raw);
        if (! $parsed['ok']) {
            return new \WP_Error('dbvc_connected_config_invalid', 'This is not a valid environment configuration file. Nothing was imported.', ['status' => 400, 'errors' => $parsed['errors']]);
        }
        // Binds the apply to the reviewed bytes: a file swapped between preview and apply is refused.
        if (! hash_equals($expected_checksum, $parsed['checksum'])) {
            return new \WP_Error('dbvc_connected_config_checksum_mismatch', 'This file does not match the one you previewed. Preview it again before applying.', ['status' => 409]);
        }

        $preview = $this->describe($parsed);
        if (! $preview['can_apply']) {
            return new \WP_Error('dbvc_connected_config_blocked', 'This file cannot be applied here: ' . implode(' ', $preview['blocking']), ['status' => 409, 'blocking' => $preview['blocking']]);
        }

        $bundle = $parsed['bundle'];
        $connector = isset($bundle['connector']) ? $bundle['connector'] : [];
        $rows = $preview['rows'];
        $changed = array_filter($rows, static function ($row) {
            return $row['group'] === 'connector' && $row['state'] !== self::STATE_UNCHANGED;
        });
        $changed_keys = array_fill_keys(array_map(static function ($row) {
            return $row['key'];
        }, $changed), true);

        $errors = [];
        if ($changed_keys !== []) {
            $errors = $this->write_policy($connector, $changed_keys);
        }

        $enrollment = ['state' => $preview['enrollment']['state'] ?? '', 'attempted' => false, 'ok' => null];
        if (($preview['enrollment']['state'] ?? '') === self::ENROLL_WILL) {
            $enrollment['attempted'] = true;
            $result = call_user_func($this->enroll, (string) $bundle['hub']['url'], (string) $bundle['hub']['invitation']['token']);
            if (is_wp_error($result)) {
                $enrollment['ok'] = false;
                $enrollment['error_code'] = $result->get_error_code();
                $enrollment['error'] = $result->get_error_message();
            } else {
                $enrollment['ok'] = true;
                $enrollment['environment_id'] = (string) ($result['environment_id'] ?? '');
                $enrollment['hub_url'] = (string) ($result['hub_url'] ?? '');
                $enrollment['client_id'] = (string) ($result['client_id'] ?? '');
            }
        }

        $this->audit($parsed, $preview, $enrollment, $errors);

        return [
            'applied' => true,
            'checksum' => $parsed['checksum'],
            'label' => $preview['label'],
            'rows' => $rows,
            'changed' => count($changed),
            'enrollment' => $enrollment,
            'errors' => $errors,
            'inventory' => $this->inventory(),
            'applied_at' => gmdate('Y-m-d H:i:s'),
        ];
    }

    /**
     * @param array<string, mixed> $parsed EnvironmentConfigBundle::parse() result (ok).
     * @return array<string, mixed>
     */
    private function describe(array $parsed)
    {
        $bundle = $parsed['bundle'];
        $connector = isset($bundle['connector']) ? $bundle['connector'] : [];
        $current = $this->current_policy();
        $rows = [];
        $blocking = [];

        if (class_exists('DBVC_Connected_Environments_Addon')) {
            if (\DBVC_Connected_Environments_Addon::is_emergency_disabled()) {
                $blocking[] = 'The connector is emergency-disabled on this site (DBVC_CONNECTED_EMERGENCY_DISABLE).';
            }
            if (! \DBVC_Connected_Environments_Addon::is_runtime_supported()) {
                $blocking[] = 'Connected Environments supports single-site WordPress only.';
            }
        } else {
            $blocking[] = 'The Connected Environments add-on is not available in this installation.';
        }

        if (isset($connector['bricks_domains'])) {
            $unknown = array_values(array_diff($connector['bricks_domains'], array_keys(DomainRegistry::bricks_domain_catalog())));
            if ($unknown !== []) {
                $blocking[] = 'Unknown Bricks domain(s) for this DBVC version: ' . implode(', ', $unknown) . '.';
            }
        }

        foreach ($this->labels() as $key => $label) {
            if (! array_key_exists($key, $connector)) {
                continue;
            }
            $rows[] = $this->policy_row($key, $label, $current[$key], $connector[$key]);
        }

        $final_enabled = array_key_exists('enabled', $connector) ? (bool) $connector['enabled'] : (bool) $current['enabled'];
        if (! empty($connector['apply_enabled']) && ! $final_enabled) {
            $blocking[] = 'The file turns the apply gate on but the connector is off here; set connector.enabled to true as well.';
        }
        $enrollment = null;
        if (isset($bundle['hub'])) {
            $enrollment = $this->enrollment_row($bundle['hub'], $final_enabled, $blocking);
            $rows[] = $enrollment['row'];
        }

        $counts = ['total' => count($rows), 'new' => 0, 'changed' => 0, 'cleared' => 0, 'unchanged' => 0];
        foreach ($rows as $row) {
            if (isset($counts[$row['state']])) {
                $counts[$row['state']]++;
            }
        }

        return [
            'format' => EnvironmentConfigBundle::FORMAT,
            'checksum' => $parsed['checksum'],
            'checksum_digest' => substr($parsed['checksum'], 0, EnvironmentConfigBundle::DIGEST_LENGTH),
            'bytes' => $parsed['bytes'],
            'label' => (string) $bundle['label'],
            'generated_at' => (string) $bundle['generated_at'],
            'generated_by' => (string) $bundle['generated_by'],
            'note' => (string) $bundle['note'],
            'rows' => $rows,
            'counts' => $counts,
            'enrollment' => $enrollment ? $enrollment['summary'] : null,
            'warnings' => $this->warnings(),
            'blocking' => array_values(array_unique($blocking)),
            'can_apply' => $blocking === [],
            'previewed_at' => gmdate('Y-m-d H:i:s'),
        ];
    }

    /**
     * @param string $key
     * @param string $label
     * @param mixed  $current
     * @param mixed  $incoming
     * @return array<string, mixed>
     */
    private function policy_row($key, $label, $current, $incoming)
    {
        $row = [
            'group' => 'connector',
            'key' => $key,
            'label' => $label,
            'current' => $this->display($current),
            'incoming' => $this->display($incoming),
            'state' => self::STATE_UNCHANGED,
            'note' => '',
            'safety_gate' => $key === 'apply_enabled',
        ];

        if (in_array($key, EnvironmentConfigBundle::CONNECTOR_SLUG_LISTS, true)) {
            $before = $this->sorted($current);
            $after = $this->sorted($incoming);
            $row['added'] = array_values(array_diff($after, $before));
            $row['removed'] = array_values(array_diff($before, $after));
            if ($before === $after) {
                $row['state'] = self::STATE_UNCHANGED;
            } elseif ($after === []) {
                $row['state'] = self::STATE_CLEARED;
            } elseif ($before === []) {
                $row['state'] = self::STATE_NEW;
            } else {
                $row['state'] = self::STATE_CHANGED;
            }
        } elseif ($key === 'post_type_meta') {
            $before = EnvironmentConfigBundle::normalize_type_meta($current);
            $after = EnvironmentConfigBundle::normalize_type_meta($incoming);
            if ($before === $after) {
                $row['state'] = self::STATE_UNCHANGED;
            } elseif ($after === []) {
                $row['state'] = self::STATE_CLEARED;
            } elseif ($before === []) {
                $row['state'] = self::STATE_NEW;
            } else {
                $row['state'] = self::STATE_CHANGED;
            }
        } else {
            $row['state'] = (bool) $current === (bool) $incoming ? self::STATE_UNCHANGED : self::STATE_CHANGED;
        }

        if ($key === 'apply_enabled' && $incoming === true && $row['state'] !== self::STATE_UNCHANGED) {
            $row['note'] = 'Turns ON this site\'s apply gate: approved releases from the hub will be written here.';
        } elseif ($key === 'enabled' && $incoming === false && $row['state'] !== self::STATE_UNCHANGED) {
            $row['note'] = 'Turns the connector OFF on this site.';
        }
        $filter = 'dbvc_connected_' . $key;
        if (in_array($key, ['post_domains', 'post_apply_domains', 'bricks_domains', 'receipt_values'], true) && has_filter($filter)) {
            $row['note'] = trim($row['note'] . ' A `' . $filter . '` filter on this site also adjusts the effective value.');
        }

        return $row;
    }

    /**
     * @param array<string, mixed> $hub
     * @param bool                 $final_enabled
     * @param array<int, string>   $blocking
     * @return array{row: array<string, mixed>, summary: array<string, mixed>}
     */
    private function enrollment_row(array $hub, $final_enabled, array &$blocking)
    {
        $state = $this->state();
        $enrolled = $this->is_enrolled($state);
        $current_hub = $enrolled ? (string) $state['hub_url'] : '';
        $url = (string) $hub['url'];
        $valid = HubClient::validate_hub_url($url);
        if (is_wp_error($valid)) {
            $blocking[] = 'Hub URL: ' . $valid->get_error_message();
        }
        $same_hub = $enrolled && $this->same_hub($current_hub, $url);
        $invitation = isset($hub['invitation']) ? $hub['invitation'] : null;

        $summary = [
            'hub_url' => $url,
            'current_hub_url' => $current_hub,
            'enrolled' => $enrolled,
            'environment_id' => $enrolled ? (string) $state['environment_id'] : '',
            'has_invitation' => $invitation !== null,
            'invitation_digest' => $invitation ? EnvironmentConfigBundle::digest($invitation['token']) : '',
            'invitation_expires_at' => $invitation ? (string) $invitation['expires_at'] : '',
            'invitation_client_id' => $invitation ? (string) $invitation['client_id'] : '',
            'invitation_label' => $invitation ? (string) $invitation['environment_label'] : '',
        ];

        if ($invitation === null) {
            if ($same_hub) {
                $summary['state'] = self::ENROLL_ALREADY;
                $note = 'Enrolled with this hub as ' . $summary['environment_id'] . '.';
            } elseif ($enrolled) {
                $summary['state'] = self::ENROLL_OTHER_HUB;
                $note = 'This site is enrolled with a different hub (' . $current_hub . '); the hub URL in the file is ignored.';
            } else {
                $summary['state'] = self::ENROLL_NO_INVITATION;
                $note = 'The file names a hub but carries no invitation, so this site is not enrolled. Ask the hub for a setup file (Environments → Invite).';
            }
        } elseif ($same_hub) {
            $summary['state'] = self::ENROLL_ALREADY;
            $note = 'Already enrolled with this hub as ' . $summary['environment_id'] . '; the invitation is not used and stays valid on the hub until it expires.';
        } elseif ($enrolled) {
            $summary['state'] = self::ENROLL_BLOCKED_OTHER_HUB;
            $note = 'This site is enrolled with a different hub (' . $current_hub . '). Revoke it there first; this file will not re-enroll it.';
            $blocking[] = $note;
        } elseif ($invitation['expires_at'] !== '' && strtotime($invitation['expires_at'] . ' UTC') < time()) {
            $summary['state'] = self::ENROLL_BLOCKED_EXPIRED;
            $note = 'The invitation expired at ' . $invitation['expires_at'] . ' UTC. Ask the hub for a new setup file.';
            $blocking[] = $note;
        } elseif (! $final_enabled) {
            $summary['state'] = self::ENROLL_BLOCKED_DISABLED;
            $note = 'Enrolling needs the connector on: set connector.enabled to true in the file, or enable it first.';
            $blocking[] = $note;
        } else {
            $summary['state'] = self::ENROLL_WILL;
            $note = 'Enrolls this site with the hub using the single-use invitation; the hub issues this site its own identity and credential.';
        }

        $current_display = $enrolled ? $current_hub . ' (' . $summary['environment_id'] . ')' : 'not enrolled';
        $incoming_display = $url . ($invitation ? ' + invitation sha256:' . $summary['invitation_digest'] . ($invitation['expires_at'] !== '' ? ', expires ' . $invitation['expires_at'] . ' UTC' : '') : '');

        return [
            'summary' => $summary,
            'row' => [
                'group' => 'enrollment',
                'key' => 'enrollment',
                'label' => 'Hub enrollment',
                'current' => $current_display,
                'incoming' => $incoming_display,
                'state' => $summary['state'] === self::ENROLL_WILL ? self::STATE_NEW : ($summary['state'] === self::ENROLL_ALREADY ? self::STATE_UNCHANGED : $summary['state']),
                'enrollment_state' => $summary['state'],
                'note' => $note,
                'sensitive' => $invitation !== null,
                'safety_gate' => false,
            ],
        ];
    }

    /**
     * Write only the changed policy keys. save_settings() owns the enable
     * lifecycle (schema install, provisional identity, reconciliation).
     *
     * @param array<string, mixed> $connector
     * @param array<string, bool>  $changed_keys
     * @return array<int, string> Errors reported by the settings owner.
     */
    private function write_policy(array $connector, array $changed_keys)
    {
        $current = $this->current_policy();
        $was_enabled = (bool) $current['enabled'];
        $errors = [];

        $added_bricks = [];
        if (isset($changed_keys['bricks_domains'])) {
            $added_bricks = array_values(array_diff($connector['bricks_domains'], $current['bricks_domains']));
            update_option(DomainRegistry::OPTION_BRICKS_DOMAINS, array_values($connector['bricks_domains']));
            DomainRegistry::reset_observers();
        }
        if (isset($changed_keys['receipt_values'])) {
            update_option(ReceiptRedactor::OPTION, $connector['receipt_values'] ? '1' : '0');
        }

        $settings_keys = ['enabled', 'apply_enabled', 'post_domains', 'post_apply_domains', 'post_type_meta'];
        if (array_intersect_key($changed_keys, array_flip($settings_keys)) !== []) {
            $final_enabled = array_key_exists('enabled', $connector) ? (bool) $connector['enabled'] : $was_enabled;
            $final_apply = array_key_exists('apply_enabled', $connector) ? (bool) $connector['apply_enabled'] : (bool) $current['apply_enabled'];
            $request = [];
            if ($final_enabled) {
                $request[\DBVC_Connected_Environments_Addon::OPTION_ENABLED] = '1';
            }
            if ($final_enabled && $final_apply) {
                $request[\DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED] = '1';
            }
            if (isset($changed_keys['post_domains'])) {
                $request[DomainRegistry::OPTION_POST_DOMAINS] = implode("\n", $connector['post_domains']);
            }
            if (isset($changed_keys['post_apply_domains'])) {
                $request[DomainRegistry::OPTION_POST_APPLY_DOMAINS] = implode("\n", $connector['post_apply_domains']);
            }
            if (isset($changed_keys['post_type_meta'])) {
                $meta = $connector['post_type_meta'];
                $request[DomainRegistry::OPTION_POST_TYPE_META] = $meta === [] ? '' : (string) wp_json_encode($meta);
            }
            $result = \DBVC_Connected_Environments_Addon::save_settings($request);
            $errors = array_values(array_map('strval', (array) ($result['errors'] ?? [])));
        }

        // Enable-from-disabled already reconciled every domain; an already-enabled
        // connector starts observing each newly opted-in Bricks domain now.
        if ($added_bricks !== [] && $was_enabled && Schema::is_ready()) {
            $catalog = DomainRegistry::bricks_domain_catalog();
            foreach ($added_bricks as $slug) {
                if (isset($catalog[$slug]['domain'])) {
                    \DBVC_Connected_Environments_Addon::request_reconciliation((string) $catalog[$slug]['domain'], 'config_import');
                }
            }
        }

        return $errors;
    }

    /**
     * @param array<string, mixed> $parsed
     * @param array<string, mixed> $preview
     * @param array<string, mixed> $enrollment
     * @param array<int, string>   $errors
     * @return void
     */
    private function audit(array $parsed, array $preview, array $enrollment, array $errors)
    {
        if (! class_exists('DBVC_Database') || ! method_exists('DBVC_Database', 'log_activity')) {
            return;
        }
        $rows = [];
        foreach ($preview['rows'] as $row) {
            $rows[] = ['key' => $row['key'], 'state' => $row['state']];
        }
        $changed = count(array_filter($rows, static function ($row) {
            return $row['key'] !== 'enrollment' && $row['state'] !== self::STATE_UNCHANGED;
        }));
        $failed = $enrollment['ok'] === false || $errors !== [];
        $message = sprintf(
            'Imported environment configuration "%s": %d setting(s) changed; enrollment %s.',
            $preview['label'] !== '' ? $preview['label'] : $preview['checksum_digest'],
            $changed,
            $enrollment['attempted'] ? ($enrollment['ok'] ? 'succeeded' : 'failed') : (string) $enrollment['state']
        );
        \DBVC_Database::log_activity(self::ACTIVITY_EVENT, $failed ? 'warning' : 'info', $message, [
            'checksum_digest' => $preview['checksum_digest'],
            'label' => $preview['label'],
            'generated_at' => $preview['generated_at'],
            'generated_by' => $preview['generated_by'],
            'rows' => $rows,
            'enrollment' => [
                'state' => (string) $enrollment['state'],
                'attempted' => (bool) $enrollment['attempted'],
                'ok' => $enrollment['ok'],
                'environment_id' => (string) ($enrollment['environment_id'] ?? ''),
                'error_code' => (string) ($enrollment['error_code'] ?? ''),
                'invitation_digest' => (string) ($preview['enrollment']['invitation_digest'] ?? ''),
            ],
            'errors' => $errors,
        ]);
    }

    /**
     * Stored (unfiltered) values of every portable policy key.
     *
     * @return array<string, mixed>
     */
    private function current_policy()
    {
        $enabled = class_exists('DBVC_Connected_Environments_Addon') && get_option(\DBVC_Connected_Environments_Addon::OPTION_ENABLED, '0') === '1';
        $receipt = get_option(ReceiptRedactor::OPTION, false);

        return [
            'enabled' => $enabled,
            'apply_enabled' => $enabled && class_exists('DBVC_Connected_Environments_Addon') && get_option(\DBVC_Connected_Environments_Addon::OPTION_APPLY_ENABLED, '0') === '1',
            'post_domains' => $this->stored_slugs(DomainRegistry::OPTION_POST_DOMAINS),
            'post_apply_domains' => $this->stored_slugs(DomainRegistry::OPTION_POST_APPLY_DOMAINS),
            'bricks_domains' => $this->stored_slugs(DomainRegistry::OPTION_BRICKS_DOMAINS),
            'post_type_meta' => EnvironmentConfigBundle::normalize_type_meta(get_option(DomainRegistry::OPTION_POST_TYPE_META, [])),
            'receipt_values' => $receipt === true || $receipt === 1 || $receipt === '1' || $receipt === 'on',
        ];
    }

    /**
     * @return array<string, string>
     */
    private function labels()
    {
        return [
            'enabled' => 'Connector enabled',
            'apply_enabled' => 'Apply gate (let approved releases write here)',
            'post_domains' => 'Observed post types',
            'post_apply_domains' => 'Post types releases may apply',
            'bricks_domains' => 'Opt-in Bricks domains',
            'post_type_meta' => 'Per-type meta & term policy',
            'receipt_values' => 'Before/after values in receipts',
        ];
    }

    /**
     * @return array<int, array{code: string, message: string}>
     */
    private function warnings()
    {
        $warnings = [];
        $placeholder = 'put your unique phrase here';
        foreach (['AUTH_KEY', 'AUTH_SALT'] as $constant) {
            if (! defined($constant) || (string) constant($constant) === '' || (string) constant($constant) === $placeholder) {
                $warnings[] = [
                    'code' => 'wp_config_salts_missing',
                    'message' => 'AUTH_KEY / AUTH_SALT are not set in wp-config.php, so the key protecting the hub credential is read from the database it protects. Add real salts to wp-config.php (https://api.wordpress.org/secret-key/1.1/salt/) before enrolling.',
                ];
                break;
            }
        }

        return $warnings;
    }

    /**
     * @param string $option
     * @return array<int, string>
     */
    private function stored_slugs($option)
    {
        $stored = get_option($option, []);
        $out = [];
        foreach ((is_array($stored) ? $stored : []) as $slug) {
            $slug = sanitize_key((string) $slug);
            if ($slug !== '') {
                $out[$slug] = true;
            }
        }

        return array_map('strval', array_keys($out));
    }

    /**
     * @return array<string, mixed>|null
     */
    private function state()
    {
        Schema::reset_memo();
        if (! Schema::is_ready()) {
            return null;
        }

        return (new StateStore())->get();
    }

    /**
     * @param array<string, mixed>|null $state
     * @return bool
     */
    private function is_enrolled($state)
    {
        return is_array($state) && (string) $state['enrollment_state'] === StateStore::ENROLLMENT_ENROLLED;
    }

    /**
     * @param string $a
     * @param string $b
     * @return bool
     */
    private function same_hub($a, $b)
    {
        $normalize = static function ($url) {
            return strtolower(rtrim(trim((string) $url), '/'));
        };

        return $normalize($a) !== '' && $normalize($a) === $normalize($b);
    }

    /**
     * @param mixed $value
     * @return array<int, string>
     */
    private function sorted($value)
    {
        $value = array_map('strval', is_array($value) ? $value : []);
        sort($value);

        return array_values(array_unique($value));
    }

    /**
     * Operator-facing rendering of a non-secret policy value.
     *
     * @param mixed $value
     * @return string
     */
    private function display($value)
    {
        if (is_bool($value)) {
            return $value ? 'on' : 'off';
        }
        if (is_array($value)) {
            if ($value === []) {
                return '(none)';
            }
            if (array_keys($value) === range(0, count($value) - 1)) {
                return implode(', ', array_map('strval', $value));
            }
            $json = (string) wp_json_encode($value, JSON_UNESCAPED_SLASHES);

            return strlen($json) > 300 ? substr($json, 0, 300) . '…' : $json;
        }

        return (string) $value;
    }
}
