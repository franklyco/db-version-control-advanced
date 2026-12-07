<?php

namespace Dbvc\AgencyControl\Enrollment;

use Dbvc\ConnectedProtocol\EnvironmentConfigBundle;

/**
 * Hub side of the environment configuration import: mint one single-use
 * invitation and wrap it, with this hub's URL and the agency's connector
 * policy, into a `dbvc-connected-config/1` setup file for one new client site.
 *
 * The policy normally comes from `wp dbvc connected config-export` on a
 * configured client site; only its `connector` section is used (a hub URL or
 * invitation in it is replaced by this hub's). Without one the file carries
 * `connector.enabled = true` only, which is what enrollment needs.
 *
 * The policy is validated BEFORE the invitation is minted, so a bad policy
 * never leaves an orphan invitation. The returned file contains the token in
 * the clear, exactly like the `invite` response: it is shown (downloaded) once,
 * and the hub keeps only the token's hash. Revoke an unused one with
 * {@see EnrollmentService::revoke_invitation()}.
 */
final class SetupFileService
{
    /** Default lifetime of a setup-file invitation (a file travels slower than a pasted token). */
    public const DEFAULT_TTL_SECONDS = 86400;

    /**
     * @var EnrollmentService
     */
    private $enrollment;

    public function __construct(?EnrollmentService $enrollment = null)
    {
        $this->enrollment = $enrollment ?: new EnrollmentService();
    }

    /**
     * @param array<string, mixed> $args   agency_id, client_id, environment_label, environment_id, ttl_seconds
     * @param string               $policy Optional raw policy file (dbvc-connected-config/1).
     * @return array<string, mixed>|\WP_Error json, filename, invitation_id, expires_at, client_id, invitation_digest
     */
    public function create(array $args, $policy = '')
    {
        $connector = ['enabled' => true];
        $policy = (string) $policy;
        if (trim($policy) !== '') {
            $parsed = EnvironmentConfigBundle::parse($policy);
            if (! $parsed['ok']) {
                return new \WP_Error('dbvc_agency_setup_policy_invalid', 'The policy file is not a valid environment configuration file; no invitation was created.', ['status' => 400, 'errors' => $parsed['errors']]);
            }
            if (empty($parsed['bundle']['connector'])) {
                return new \WP_Error('dbvc_agency_setup_policy_empty', 'The policy file has no connector section; no invitation was created.', ['status' => 400]);
            }
            $connector = $parsed['bundle']['connector'];
            if (array_key_exists('enabled', $connector) && $connector['enabled'] === false) {
                return new \WP_Error('dbvc_agency_setup_policy_disabled', 'The policy file turns the connector off, so the new site could not enroll; no invitation was created.', ['status' => 400]);
            }
            $connector['enabled'] = true;
        }

        $args['ttl_seconds'] = (int) ($args['ttl_seconds'] ?? self::DEFAULT_TTL_SECONDS);
        $invite = $this->enrollment->invite($args);
        if (is_wp_error($invite)) {
            return $invite;
        }

        $host = (string) wp_parse_url(home_url('/'), PHP_URL_HOST);
        $label = trim((string) ($args['environment_label'] ?? ''));
        $bundle = [
            'format' => EnvironmentConfigBundle::FORMAT,
            'generated_at' => gmdate('Y-m-d\TH:i:s\Z'),
            'generated_by' => $host,
            'label' => $label !== '' ? $label : 'Setup for client ' . $invite['client_id'],
            'note' => 'Single-use setup file for ONE new site: import it on that site (Connected Environments > Settings > Import configuration, or wp dbvc connected config-import <file>). It holds an enrollment invitation that expires at ' . $invite['expires_at'] . ' UTC; keep it out of repositories and shared folders, and revoke it on the hub if it is not used.',
            'hub' => [
                'url' => untrailingslashit((string) $invite['hub_url']),
                'invitation' => [
                    'token' => (string) $invite['token'],
                    'expires_at' => (string) $invite['expires_at'],
                    'agency_id' => (string) $invite['agency_id'],
                    'client_id' => (string) $invite['client_id'],
                    'environment_label' => mb_substr($label, 0, 191),
                ],
            ],
            'connector' => $connector,
        ];

        $json = EnvironmentConfigBundle::encode($bundle);
        // Belt and braces: the file must round-trip through the importer's own validator.
        $check = EnvironmentConfigBundle::parse($json);
        if (! $check['ok']) {
            $this->enrollment->revoke_invitation((int) $invite['invitation_id']);
            return new \WP_Error('dbvc_agency_setup_file_invalid', 'The setup file could not be built; the invitation was revoked.', ['status' => 500, 'errors' => $check['errors']]);
        }

        $slug = sanitize_file_name(strtolower(($label !== '' ? $label : (string) $invite['client_id'])));

        return [
            'json' => $json,
            'filename' => 'dbvc-setup-' . ($slug !== '' ? $slug : 'site') . '-' . gmdate('Ymd') . '.json',
            'invitation_id' => (int) $invite['invitation_id'],
            'expires_at' => (string) $invite['expires_at'],
            'client_id' => (string) $invite['client_id'],
            'invitation_digest' => EnvironmentConfigBundle::digest((string) $invite['token']),
        ];
    }
}
