<?php

namespace Dbvc\ConnectedProtocol;

/**
 * The environment configuration bundle (`dbvc-connected-config/1`): one JSON
 * file an operator carries to a new client site so it can enroll with the hub
 * and take the agency's portable connector policy in one import, instead of
 * copying settings across several screens.
 *
 * The bundle deliberately carries NO site identity. A connector's
 * environment_id, installation epoch, hub principal and sealed hub secret are
 * that one installation's identity; copying them would clone it. What a new
 * site needs is the hub URL plus a single-use, expiring invitation (the hub
 * keeps only its hash and mints a fresh principal + epoch at exchange), and the
 * policy options that are meant to be the same across the fleet.
 *
 * Strict schema: every level rejects unknown keys, every string and list is
 * capped, and the whole file is capped at {@see MAX_BYTES}. A section key that
 * is absent means "leave this setting as it is"; a present key sets it exactly
 * (a list replaces the stored list), so re-importing the same file is a no-op.
 *
 * Shared by the connector (import) and the hub (setup-file minting), so both
 * sides accept exactly the same shape. Pure: no WordPress, no I/O.
 */
final class EnvironmentConfigBundle
{
    public const FORMAT = 'dbvc-connected-config/1';

    public const MAX_BYTES = 65536;
    public const MAX_DEPTH = 8;
    public const MAX_STRING_BYTES = 512;
    public const MAX_NOTE_BYTES = 2048;
    public const MAX_LIST_ENTRIES = 100;
    public const DIGEST_LENGTH = 12;

    /** Same rule the hub applies to an invitation token at exchange. */
    public const TOKEN_PATTERN = '/^[A-Za-z0-9._:-]{20,128}$/';
    /** What `sanitize_key()` keeps: a slug that would change is rejected, never rewritten. */
    public const SLUG_PATTERN = '/^[a-z0-9_-]{1,64}$/';

    private const TOP_KEYS = ['format', 'generated_at', 'generated_by', 'label', 'note', 'hub', 'connector'];
    private const HUB_KEYS = ['url', 'invitation'];
    private const INVITATION_KEYS = ['token', 'expires_at', 'agency_id', 'client_id', 'environment_label'];
    private const CONNECTOR_KEYS = ['enabled', 'apply_enabled', 'post_domains', 'post_apply_domains', 'bricks_domains', 'post_type_meta', 'receipt_values'];
    private const TYPE_META_KEYS = ['allow', 'deny', 'create_terms'];

    /** Connector policy keys whose value is a boolean. */
    public const CONNECTOR_BOOLEANS = ['enabled', 'apply_enabled', 'receipt_values'];
    /** Connector policy keys whose value is a slug list. */
    public const CONNECTOR_SLUG_LISTS = ['post_domains', 'post_apply_domains', 'bricks_domains'];

    /**
     * Decode and validate raw bundle bytes.
     *
     * @param string $raw
     * @return array{ok: bool, errors: array<int, string>, bundle: array<string, mixed>|null, checksum: string, bytes: int}
     */
    public static function parse($raw)
    {
        $raw = (string) $raw;
        // A UTF-8 BOM is not JSON; strip it before hashing so preview and apply agree.
        if (strncmp($raw, "\xEF\xBB\xBF", 3) === 0) {
            $raw = substr($raw, 3);
        }
        $bytes = strlen($raw);
        $result = ['ok' => false, 'errors' => [], 'bundle' => null, 'checksum' => '', 'bytes' => $bytes];

        if (trim($raw) === '') {
            $result['errors'][] = 'The file is empty.';
            return $result;
        }
        if ($bytes > self::MAX_BYTES) {
            $result['errors'][] = sprintf('The file is larger than the %d byte limit, so nothing was read.', self::MAX_BYTES);
            return $result;
        }
        $result['checksum'] = hash('sha256', $raw);

        $decoded = json_decode($raw, true, self::MAX_DEPTH);
        if (json_last_error() !== JSON_ERROR_NONE || ! is_array($decoded) || self::is_list($decoded)) {
            $result['errors'][] = 'The file is not a JSON object (or nests deeper than ' . self::MAX_DEPTH . ' levels).';
            return $result;
        }

        $errors = [];
        $bundle = self::validate($decoded, $errors);
        $result['errors'] = $errors;
        if ($errors === []) {
            $result['ok'] = true;
            $result['bundle'] = $bundle;
        }

        return $result;
    }

    /**
     * Validate an already-decoded bundle and return its normalized form.
     *
     * @param array<string, mixed> $data
     * @param array<int, string>   $errors Appended to; never contains a value, only paths.
     * @return array<string, mixed>
     */
    public static function validate(array $data, array &$errors)
    {
        self::reject_unknown($data, self::TOP_KEYS, '', $errors);

        if (($data['format'] ?? null) !== self::FORMAT) {
            $errors[] = 'format must be "' . self::FORMAT . '".';
        }
        $bundle = ['format' => self::FORMAT];
        $bundle['generated_at'] = self::string_field($data, 'generated_at', 'generated_at', true, 64, $errors);
        foreach (['generated_by' => self::MAX_STRING_BYTES, 'label' => self::MAX_STRING_BYTES, 'note' => self::MAX_NOTE_BYTES] as $key => $max) {
            $bundle[$key] = self::string_field($data, $key, $key, false, $max, $errors);
        }

        if (! array_key_exists('hub', $data) && ! array_key_exists('connector', $data)) {
            $errors[] = 'The bundle needs a hub section, a connector section, or both.';
        }

        if (array_key_exists('hub', $data)) {
            $bundle['hub'] = self::validate_hub($data['hub'], $errors);
        }
        if (array_key_exists('connector', $data)) {
            $bundle['connector'] = self::validate_connector($data['connector'], $errors);
        }

        return $bundle;
    }

    /**
     * Short public digest of a value (never the value itself).
     *
     * @param string $value
     * @return string
     */
    public static function digest($value)
    {
        $value = (string) $value;

        return $value === '' ? '' : substr(hash('sha256', $value), 0, self::DIGEST_LENGTH);
    }

    /**
     * Canonical JSON for a bundle the operator will save (pretty, stable key order).
     *
     * @param array<string, mixed> $bundle
     * @return string
     */
    public static function encode(array $bundle)
    {
        $json = json_encode($bundle, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

        return is_string($json) ? $json . "\n" : '';
    }

    /**
     * Normalize one post-type meta policy entry to its full shape.
     *
     * @param array<string, mixed> $entry
     * @return array{allow: array<int, string>, deny: array<int, string>, create_terms: bool}
     */
    public static function normalize_type_meta_entry(array $entry)
    {
        $list = static function ($value) {
            $out = [];
            foreach ((array) $value as $key) {
                $key = trim((string) $key);
                if ($key !== '') {
                    $out[$key] = true;
                }
            }
            $keys = array_map('strval', array_keys($out));
            sort($keys);

            return $keys;
        };

        return [
            'allow' => $list($entry['allow'] ?? []),
            'deny' => $list($entry['deny'] ?? []),
            'create_terms' => ! empty($entry['create_terms']),
        ];
    }

    /**
     * Normalize a whole post_type_meta map: full entry shape, sorted by type,
     * entries with nothing set dropped. Used to compare stored vs bundle.
     *
     * @param mixed $value
     * @return array<string, array{allow: array<int, string>, deny: array<int, string>, create_terms: bool}>
     */
    public static function normalize_type_meta($value)
    {
        $out = [];
        foreach ((is_array($value) ? $value : []) as $type => $entry) {
            if (! is_array($entry)) {
                continue;
            }
            $normalized = self::normalize_type_meta_entry($entry);
            if ($normalized['allow'] === [] && $normalized['deny'] === [] && ! $normalized['create_terms']) {
                continue;
            }
            $out[(string) $type] = $normalized;
        }
        ksort($out);

        return $out;
    }

    /**
     * @param mixed              $hub
     * @param array<int, string> $errors
     * @return array<string, mixed>
     */
    private static function validate_hub($hub, array &$errors)
    {
        if (! is_array($hub) || ($hub !== [] && self::is_list($hub))) {
            $errors[] = 'hub must be an object.';
            return [];
        }
        self::reject_unknown($hub, self::HUB_KEYS, 'hub.', $errors);
        $out = ['url' => self::string_field($hub, 'url', 'hub.url', true, self::MAX_STRING_BYTES, $errors)];
        if ($out['url'] !== '' && ! preg_match('#^https?://[^\s/?\#]+#i', $out['url'])) {
            $errors[] = 'hub.url must be an absolute http(s) URL.';
        }

        if (array_key_exists('invitation', $hub)) {
            $invitation = $hub['invitation'];
            if (! is_array($invitation) || ($invitation !== [] && self::is_list($invitation))) {
                $errors[] = 'hub.invitation must be an object.';
                return $out;
            }
            self::reject_unknown($invitation, self::INVITATION_KEYS, 'hub.invitation.', $errors);
            $token = self::string_field($invitation, 'token', 'hub.invitation.token', true, 128, $errors);
            if ($token !== '' && ! preg_match(self::TOKEN_PATTERN, $token)) {
                $errors[] = 'hub.invitation.token is not a well-formed invitation token.';
            }
            $out['invitation'] = [
                'token' => $token,
                'expires_at' => self::string_field($invitation, 'expires_at', 'hub.invitation.expires_at', false, 32, $errors),
                'agency_id' => self::identifier_field($invitation, 'agency_id', 'hub.invitation.agency_id', $errors),
                'client_id' => self::identifier_field($invitation, 'client_id', 'hub.invitation.client_id', $errors),
                'environment_label' => self::string_field($invitation, 'environment_label', 'hub.invitation.environment_label', false, 191, $errors),
            ];
            if ($out['invitation']['expires_at'] !== '' && strtotime($out['invitation']['expires_at'] . ' UTC') === false) {
                $errors[] = 'hub.invitation.expires_at must be a UTC date-time (YYYY-MM-DD HH:MM:SS).';
            }
        }

        return $out;
    }

    /**
     * @param mixed              $connector
     * @param array<int, string> $errors
     * @return array<string, mixed>
     */
    private static function validate_connector($connector, array &$errors)
    {
        if (! is_array($connector) || ($connector !== [] && self::is_list($connector))) {
            $errors[] = 'connector must be an object.';
            return [];
        }
        self::reject_unknown($connector, self::CONNECTOR_KEYS, 'connector.', $errors);
        if ($connector === []) {
            $errors[] = 'connector must set at least one setting (omit the section instead).';
        }

        $out = [];
        foreach (self::CONNECTOR_BOOLEANS as $key) {
            if (! array_key_exists($key, $connector)) {
                continue;
            }
            if (! is_bool($connector[$key])) {
                $errors[] = 'connector.' . $key . ' must be true or false.';
                continue;
            }
            $out[$key] = $connector[$key];
        }
        foreach (self::CONNECTOR_SLUG_LISTS as $key) {
            if (array_key_exists($key, $connector)) {
                $out[$key] = self::slug_list($connector[$key], 'connector.' . $key, $errors);
            }
        }
        if (array_key_exists('post_type_meta', $connector)) {
            $out['post_type_meta'] = self::type_meta($connector['post_type_meta'], $errors);
        }
        if (! empty($out['apply_enabled']) && array_key_exists('enabled', $out) && $out['enabled'] === false) {
            $errors[] = 'connector.apply_enabled cannot be true while connector.enabled is false.';
        }

        return $out;
    }

    /**
     * @param mixed              $value
     * @param string             $path
     * @param array<int, string> $errors
     * @return array<int, string>
     */
    private static function slug_list($value, $path, array &$errors)
    {
        if (! is_array($value) || ($value !== [] && ! self::is_list($value))) {
            $errors[] = $path . ' must be a list of slugs.';
            return [];
        }
        if (count($value) > self::MAX_LIST_ENTRIES) {
            $errors[] = sprintf('%s has more than %d entries.', $path, self::MAX_LIST_ENTRIES);
            return [];
        }
        $out = [];
        foreach ($value as $index => $slug) {
            if (! is_string($slug) || ! preg_match(self::SLUG_PATTERN, $slug)) {
                $errors[] = sprintf('%s[%d] must be a lowercase slug (a-z, 0-9, _ and -).', $path, $index);
                continue;
            }
            $out[$slug] = true;
        }

        return array_map('strval', array_keys($out));
    }

    /**
     * @param mixed              $value
     * @param array<int, string> $errors
     * @return array<string, array{allow: array<int, string>, deny: array<int, string>, create_terms: bool}>
     */
    private static function type_meta($value, array &$errors)
    {
        if (! is_array($value) || ($value !== [] && self::is_list($value))) {
            $errors[] = 'connector.post_type_meta must be an object keyed by post-type slug.';
            return [];
        }
        if (count($value) > self::MAX_LIST_ENTRIES) {
            $errors[] = sprintf('connector.post_type_meta has more than %d post types.', self::MAX_LIST_ENTRIES);
            return [];
        }
        $out = [];
        foreach ($value as $type => $entry) {
            $type = (string) $type;
            $path = 'connector.post_type_meta.' . (preg_match(self::SLUG_PATTERN, $type) ? $type : '?');
            if (! preg_match(self::SLUG_PATTERN, $type)) {
                $errors[] = 'connector.post_type_meta keys must be lowercase post-type slugs.';
                continue;
            }
            if (! is_array($entry) || ($entry !== [] && self::is_list($entry))) {
                $errors[] = $path . ' must be an object with allow, deny and/or create_terms.';
                continue;
            }
            self::reject_unknown($entry, self::TYPE_META_KEYS, $path . '.', $errors);
            foreach (['allow', 'deny'] as $list_key) {
                if (! array_key_exists($list_key, $entry)) {
                    continue;
                }
                $list = $entry[$list_key];
                if (! is_array($list) || ($list !== [] && ! self::is_list($list)) || count($list) > self::MAX_LIST_ENTRIES) {
                    $errors[] = sprintf('%s.%s must be a list of at most %d meta keys.', $path, $list_key, self::MAX_LIST_ENTRIES);
                    continue;
                }
                foreach ($list as $index => $key) {
                    if (! is_string($key) || $key === '' || strlen($key) > 191 || ! self::is_printable($key)) {
                        $errors[] = sprintf('%s.%s[%d] must be a printable meta key of at most 191 bytes.', $path, $list_key, $index);
                    }
                }
            }
            if (array_key_exists('create_terms', $entry) && ! is_bool($entry['create_terms'])) {
                $errors[] = $path . '.create_terms must be true or false.';
            }
            $out[$type] = self::normalize_type_meta_entry($entry);
        }
        ksort($out);

        return $out;
    }

    /**
     * @param array<string, mixed> $data
     * @param string               $key
     * @param string               $path
     * @param bool                 $required
     * @param int                  $max
     * @param array<int, string>   $errors
     * @return string
     */
    private static function string_field(array $data, $key, $path, $required, $max, array &$errors)
    {
        if (! array_key_exists($key, $data)) {
            if ($required) {
                $errors[] = $path . ' is required.';
            }
            return '';
        }
        $value = $data[$key];
        if (! is_string($value)) {
            $errors[] = $path . ' must be a string.';
            return '';
        }
        $value = trim($value);
        if ($required && $value === '') {
            $errors[] = $path . ' must not be empty.';
            return '';
        }
        if (strlen($value) > $max) {
            $errors[] = sprintf('%s is longer than %d bytes.', $path, $max);
            return '';
        }
        if ($value !== '' && ! self::is_printable($value)) {
            $errors[] = $path . ' contains control characters.';
            return '';
        }

        return $value;
    }

    /**
     * @param array<string, mixed> $data
     * @param string               $key
     * @param string               $path
     * @param array<int, string>   $errors
     * @return string
     */
    private static function identifier_field(array $data, $key, $path, array &$errors)
    {
        $value = self::string_field($data, $key, $path, false, 128, $errors);
        if ($value !== '' && ! ObservationEvent::isIdentifier($value)) {
            $errors[] = $path . ' must be a bounded ASCII identifier.';
            return '';
        }

        return $value;
    }

    /**
     * @param array<string, mixed> $data
     * @param array<int, string>   $allowed
     * @param string               $prefix
     * @param array<int, string>   $errors
     * @return void
     */
    private static function reject_unknown(array $data, array $allowed, $prefix, array &$errors)
    {
        $unknown = array_diff(array_map('strval', array_keys($data)), $allowed);
        if ($unknown === []) {
            return;
        }
        $names = [];
        foreach ($unknown as $name) {
            // Name, not value; cap and strip so a hostile key cannot flood the message.
            $names[] = $prefix . substr(preg_replace('/[^A-Za-z0-9_.-]/', '?', $name), 0, 64);
        }
        sort($names);
        $errors[] = 'Unknown field(s): ' . implode(', ', $names) . '. Nothing was imported.';
    }

    /**
     * @param string $value
     * @return bool
     */
    private static function is_printable($value)
    {
        // Any UTF-8 text without control characters (labels may be non-ASCII).
        return preg_match('/^[^\x00-\x1F\x7F]*$/u', (string) $value) === 1;
    }

    /**
     * @param array<mixed> $value
     * @return bool
     */
    private static function is_list(array $value)
    {
        return $value === [] || array_keys($value) === range(0, count($value) - 1);
    }
}
