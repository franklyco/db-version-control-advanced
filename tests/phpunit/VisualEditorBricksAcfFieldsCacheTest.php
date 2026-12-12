<?php

use Dbvc\VisualEditor\Performance\Bricks\AcfFieldsCache;
use Dbvc\VisualEditor\Performance\Bricks\AcfFieldsCacheTriggers;
use Dbvc\VisualEditor\Performance\Bricks\ProviderFingerprint;

/**
 * R5.later-perf-b — persistent Bricks ACF fields cache (E-161, D-083).
 *
 * No Bricks in the test environment: covers encoding, fingerprint composition,
 * triggers → salt bumps + warm scheduling, cron scheduling on toggle, the
 * fail-closed gate and context rules, settings wiring, and the invariant that
 * nothing is written unless a trigger fires or the switch is saved.
 */
class VisualEditorBricksAcfFieldsCacheTest extends WP_UnitTestCase
{
    /**
     * @var array<string, mixed>
     */
    private $previous_options = [];

    public function set_up(): void
    {
        parent::set_up();

        foreach ([
            AcfFieldsCache::OPTION_ENABLED, AcfFieldsCache::OPTION_SALT, AcfFieldsCache::OPTION_VERIFIED, AcfFieldsCache::OPTION_META,
            DBVC_Visual_Editor_Addon::OPTION_SETTINGS_VERSION, 'cron',
        ] as $option) {
            $this->previous_options[$option] = get_option($option, '__dbvc_missing_option__');
        }

        AcfFieldsCache::reset();
        AcfFieldsCacheTriggers::reset();
        delete_transient(AcfFieldsCache::transientName());
    }

    public function tear_down(): void
    {
        AcfFieldsCache::clearSchedules();

        foreach ($this->previous_options as $option => $value) {
            if ($value === '__dbvc_missing_option__') {
                delete_option($option);
            } else {
                update_option($option, $value);
            }
        }

        delete_transient(AcfFieldsCache::transientName());
        AcfFieldsCache::reset();
        AcfFieldsCacheTriggers::reset();
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_enabled');
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_trigger_post_types');
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_salt');
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_ttl');
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_verify_time_limit');
        parent::tear_down();
    }

    // ---------------------------------------------------------------------
    // Payload
    // ---------------------------------------------------------------------

    public function test_encode_decode_round_trips_nested_arrays_and_rejects_garbage(): void
    {
        $fields = [
            ['key' => 'field_a', 'type' => 'group', 'sub_fields' => [['key' => 'field_b', 'type' => 'text', 'choices' => ['x' => 'Ünïcode ✓']]], '_bricks_locations' => ['option' => 1]],
            ['key' => 'field_c', 'type' => 'repeater', 'sub_fields' => [], 'conditional_logic' => 0, 'wrapper' => ['width' => '', 'class' => '', 'id' => '']],
        ];
        $encoded = AcfFieldsCache::encode($fields);
        $this->assertIsString($encoded);
        $this->assertSame($fields, AcfFieldsCache::decode($encoded));
        $this->assertNull(AcfFieldsCache::decode('not base64 !!'));
        $this->assertNull(AcfFieldsCache::decode(base64_encode('not gzip')));
        $this->assertNull(AcfFieldsCache::decode(base64_encode(gzcompress(serialize('a string, not an array')))));
        $this->assertNull(AcfFieldsCache::decode(base64_encode(gzcompress('O:8:"stdClass":0:{}'))), 'objects are never unserialised');
    }

    public function test_store_and_read_payload_carry_fingerprint_registrars_and_meta_and_honour_the_size_cap(): void
    {
        $fields = [['key' => 'field_a', 'type' => 'text']];
        $this->assertSame('stored', AcfFieldsCache::storeFields($fields, 'test'));
        $payload = AcfFieldsCache::readPayload();
        $this->assertNotNull($payload);
        $this->assertSame($fields, $payload['fields']);
        $this->assertSame(AcfFieldsCache::fingerprint($payload['registrars']), $payload['fingerprint'], 'fingerprint stored is the current one for the recorded registrars');
        $this->assertGreaterThan(0, $payload['built']);
        $meta = get_option(AcfFieldsCache::OPTION_META);
        $this->assertSame('test', $meta['built_by']);
        $this->assertSame(1, $meta['fields']);

        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_size_cap', function () { return 10; });
        $this->assertSame('payload_too_large', AcfFieldsCache::storeFields($fields, 'test'));
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_size_cap');
        $this->assertSame('payload_too_large', get_option(AcfFieldsCache::OPTION_META)['last_error']);
    }

    public function test_ttl_is_filterable_with_a_floor(): void
    {
        $this->assertSame(12 * HOUR_IN_SECONDS, AcfFieldsCache::ttl());
        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_ttl', function () { return 10; });
        $this->assertSame(5 * MINUTE_IN_SECONDS, AcfFieldsCache::ttl(), 'floor');
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_ttl');
        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_ttl', function () { return DAY_IN_SECONDS; });
        $this->assertSame(DAY_IN_SECONDS, AcfFieldsCache::ttl());
    }

    // ---------------------------------------------------------------------
    // Fingerprint
    // ---------------------------------------------------------------------

    public function test_fingerprint_is_stable_per_request_and_changes_with_salt_extra_and_registrar_mtimes(): void
    {
        $base = AcfFieldsCache::fingerprint();
        $this->assertSame($base, AcfFieldsCache::fingerprint(), 'memoised');

        // Salt bump → different.
        AcfFieldsCache::flush('test');
        AcfFieldsCache::reset();
        $bumped = AcfFieldsCache::fingerprint();
        $this->assertNotSame($base, $bumped);

        // Site-owner extra → different.
        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_salt', function () { return 'forms:v2'; });
        AcfFieldsCache::reset();
        $extra = AcfFieldsCache::fingerprint();
        $this->assertNotSame($bumped, $extra);
        remove_all_filters('dbvc_visual_editor_bricks_acf_fields_cache_salt');

        // Registrar file mtime → different (relative path under ABSPATH).
        $dir = ABSPATH . 'wp-content/dbvc-test-registrar';
        wp_mkdir_p($dir);
        $file = $dir . '/register.php';
        file_put_contents($file, "<?php acf_add_local_field_group([]);\n");
        touch($file, 1700000000);
        AcfFieldsCache::reset();
        $before = AcfFieldsCache::fingerprint(['wp-content/dbvc-test-registrar/register.php' => 1700000000]);
        touch($file, 1700000999);
        clearstatcache();
        AcfFieldsCache::reset();
        $after = AcfFieldsCache::fingerprint(['wp-content/dbvc-test-registrar/register.php' => 1700000000]);
        $this->assertNotSame($before, $after, 'editing a registering file invalidates without any version bump');

        // Registrar discovery finds the file (theme roots + active plugins are scanned; add ours as a plugin root).
        add_filter('option_active_plugins', function ($plugins) { return array_merge((array) $plugins, ['../dbvc-test-registrar/register.php']); });
        $found = AcfFieldsCache::discoverRegistrarFiles();
        remove_all_filters('option_active_plugins');
        $this->assertArrayHasKey('wp-content/dbvc-test-registrar/register.php', $found);

        unlink($file);
        rmdir($dir);
    }

    public function test_locale_is_part_of_the_transient_name(): void
    {
        $name = AcfFieldsCache::transientName();
        $this->assertStringStartsWith(AcfFieldsCache::TRANSIENT_PREFIX, $name);
        add_filter('locale', function () { return 'de_DE'; });
        add_filter('pre_determine_locale', function () { return 'de_DE'; });
        $this->assertNotSame($name, AcfFieldsCache::transientName());
        remove_all_filters('locale');
        remove_all_filters('pre_determine_locale');
    }

    // ---------------------------------------------------------------------
    // Triggers, warm-up, cron
    // ---------------------------------------------------------------------

    public function test_triggers_bump_the_salt_once_per_request_and_schedule_a_warm_up(): void
    {
        update_option(AcfFieldsCache::OPTION_ENABLED, '1');
        AcfFieldsCacheTriggers::register();
        $this->assertSame('', get_option(AcfFieldsCache::OPTION_SALT, ''));
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_WARM));

        do_action('acf/update_field_group', ['key' => 'group_x']);
        $salt = get_option(AcfFieldsCache::OPTION_SALT);
        $this->assertNotSame('', $salt);
        $this->assertNotFalse(wp_next_scheduled(AcfFieldsCache::CRON_WARM), 'warm-up scheduled');
        $this->assertSame('acf/update_field_group', get_option(AcfFieldsCache::OPTION_META)['flushed_by']);
        $this->assertSame(100, has_action('shutdown', 'spawn_cron'));

        // A second trigger in the same request is a no-op (one bump per request).
        do_action('switch_theme', 'x', null, null);
        $this->assertSame($salt, get_option(AcfFieldsCache::OPTION_SALT));
    }

    public function test_save_post_trigger_respects_the_filterable_post_type_list(): void
    {
        update_option(AcfFieldsCache::OPTION_ENABLED, '1');
        AcfFieldsCacheTriggers::register();
        $this->assertSame(['acf-field-group', 'acf-field'], AcfFieldsCacheTriggers::postTypes());

        $page = self::factory()->post->create(['post_type' => 'page']);
        $this->assertSame('', get_option(AcfFieldsCache::OPTION_SALT, ''), 'a page save is not a trigger by default');

        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_trigger_post_types', function ($types) { $types[] = 'page'; return $types; });
        $this->assertContains('page', AcfFieldsCacheTriggers::postTypes());
        wp_update_post(['ID' => $page, 'post_title' => 'Edited']);
        $this->assertNotSame('', get_option(AcfFieldsCache::OPTION_SALT, ''), 'configured post type flushes on save');
        $this->assertSame('save_post:page', get_option(AcfFieldsCache::OPTION_META)['flushed_by']);
    }

    public function test_verify_schedule_is_ensured_and_cleared(): void
    {
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_VERIFY));
        AcfFieldsCache::ensureVerifySchedule();
        $first = wp_next_scheduled(AcfFieldsCache::CRON_VERIFY);
        $this->assertNotFalse($first);
        AcfFieldsCache::ensureVerifySchedule();
        $this->assertSame($first, wp_next_scheduled(AcfFieldsCache::CRON_VERIFY), 'idempotent');
        AcfFieldsCache::scheduleWarm();
        AcfFieldsCache::clearSchedules();
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_VERIFY));
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_WARM));
    }

    // ---------------------------------------------------------------------
    // Verify cron time budget (open finding OF-3)
    // ---------------------------------------------------------------------

    public function test_verify_cron_restarts_the_time_limit_then_verifies(): void
    {
        $applied = $this->captureTimeLimit(60);

        $result = AcfFieldsCache::onVerifyCron();

        $this->assertSame(120, AcfFieldsCache::DEFAULT_VERIFY_TIME_LIMIT);
        $this->assertSame([120], $applied->getArrayCopy(), 'a 60 s request is raised to the default budget');
        // No Bricks here, so verify() refuses the context; returning its answer shows it ran.
        $this->assertSame('admin_context', $result['reason']);
        $this->assertSame(AcfFieldsCache::verify(false), $result);
    }

    public function test_verify_cron_time_limit_is_filterable(): void
    {
        $applied = $this->captureTimeLimit(60);
        $filter = 'dbvc_visual_editor_bricks_acf_fields_cache_verify_time_limit';

        foreach ([300, 0, -1] as $seconds) {
            add_filter($filter, static function () use ($seconds) {
                return $seconds;
            });
            $result = AcfFieldsCache::onVerifyCron();
            remove_all_filters($filter);
            $this->assertSame('admin_context', $result['reason'], 'the verify runs whatever the budget');
        }

        $this->assertSame([300, 0], $applied->getArrayCopy(), '0 lifts the limit; a negative value leaves it alone');
    }

    public function test_verify_cron_never_lowers_a_longer_limit(): void
    {
        $applied = $this->captureTimeLimit(1200);

        $result = AcfFieldsCache::onVerifyCron();

        $this->assertSame([1200], $applied->getArrayCopy(), 'a 1200 s request restarts at 1200, not at the 120 s budget');
        $this->assertSame('admin_context', $result['reason']);
    }

    public function test_verify_cron_leaves_an_unlimited_request_unlimited(): void
    {
        $applied = $this->captureTimeLimit(0);
        $filter = 'dbvc_visual_editor_bricks_acf_fields_cache_verify_time_limit';

        foreach ([120, 300, 0] as $seconds) {
            add_filter($filter, static function () use ($seconds) {
                return $seconds;
            });
            $result = AcfFieldsCache::onVerifyCron();
            remove_all_filters($filter);
            $this->assertSame('admin_context', $result['reason'], 'the verify still runs');
        }

        $this->assertSame([], $applied->getArrayCopy(), 'an unlimited request (WP-CLI, max_execution_time 0) is never capped');
    }

    /**
     * @dataProvider verifyTimeLimitCases
     */
    public function test_verify_time_limit_is_raise_only($current, $budget, $expected): void
    {
        $this->assertSame($expected, AcfFieldsCache::verifyTimeLimitFor($current, $budget));
    }

    /**
     * @return array<string, array{int, mixed, int|null}>
     */
    public function verifyTimeLimitCases(): array
    {
        return [
            'false leaves it alone' => [60, false, null],
            'null leaves it alone' => [60, null, null],
            'empty string leaves it alone' => [60, '', null],
            'numeric string counts' => [60, '240', 240],
            'short request is raised' => [30, 120, 120],
            'equal limit restarts' => [120, 120, 120],
            'longer request keeps its limit' => [1200, 120, 1200],
            'budget 0 lifts a limit' => [60, 0, 0],
            'unlimited stays unlimited' => [0, 120, null],
            'unlimited ignores budget 0' => [0, 0, null],
            'negative budget leaves it alone' => [60, -1, null],
        ];
    }

    /**
     * Report $current as the request's limit and record what onVerifyCron() applies.
     *
     * @param int $current
     * @return \ArrayObject<int, int>
     */
    private function captureTimeLimit($current): \ArrayObject
    {
        $applied = new \ArrayObject();
        AcfFieldsCache::useTimeLimitReader(static function () use ($current) {
            return $current;
        });
        AcfFieldsCache::useTimeLimitSetter(static function ($seconds) use ($applied) {
            $applied[] = $seconds;
        });

        return $applied;
    }

    // ---------------------------------------------------------------------
    // Gate, contexts, runtime invariants
    // ---------------------------------------------------------------------

    public function test_defaults_off_settings_version_and_gate_without_bricks(): void
    {
        delete_option(AcfFieldsCache::OPTION_ENABLED);
        update_option(DBVC_Visual_Editor_Addon::OPTION_SETTINGS_VERSION, '8');
        DBVC_Visual_Editor_Addon::ensure_defaults();
        $this->assertSame('0', get_option(AcfFieldsCache::OPTION_ENABLED));
        $this->assertSame('9', get_option(DBVC_Visual_Editor_Addon::OPTION_SETTINGS_VERSION));
        $this->assertFalse(AcfFieldsCache::isEnabled());
        $this->assertSame('bricks_not_loaded', AcfFieldsCache::gate());
        $this->assertNull(ProviderFingerprint::fieldsCacheCurrent());
        $this->assertFalse(ProviderFingerprint::isKnownFieldsCache(null));
        $this->assertNotEmpty(ProviderFingerprint::KNOWN_FIELDS_CACHE);

        // Disabled: one cheap hook, nothing armed.
        AcfFieldsCache::register();
        $this->assertSame(0, has_action('after_setup_theme', [AcfFieldsCache::class, 'arm']));
        AcfFieldsCache::arm();
        $this->assertSame('disabled', AcfFieldsCache::state());
        $this->assertFalse(has_action('init', [AcfFieldsCache::class, 'seed']));
        $this->assertFalse(has_action('init', [AcfFieldsCache::class, 'capture']));

        // Enabled without Bricks: triggers register, but seed/capture never hook.
        AcfFieldsCache::reset();
        update_option(AcfFieldsCache::OPTION_ENABLED, '1');
        AcfFieldsCache::register();
        AcfFieldsCache::arm();
        $this->assertSame('bricks_not_loaded', AcfFieldsCache::state());
        $this->assertFalse(has_action('init', [AcfFieldsCache::class, 'seed']));
        $this->assertFalse(has_action('init', [AcfFieldsCache::class, 'capture']));

        // seed()/capture()/verify() are defensive when called directly.
        AcfFieldsCache::seed();
        $this->assertSame('skipped_context', AcfFieldsCache::state(), 'without Bricks helpers the context check refuses');
        AcfFieldsCache::capture();
        $result = AcfFieldsCache::verify(true);
        $this->assertFalse($result['ok']);
        $this->assertSame('admin_context', $result['reason']);
        $this->assertSame('', get_option(AcfFieldsCache::OPTION_VERIFIED, ''), 'refused verify writes nothing');
        $this->assertFalse(get_transient(AcfFieldsCache::transientName()), 'nothing stored by a refused path');
    }

    public function test_filter_can_veto_or_force_the_switch(): void
    {
        update_option(AcfFieldsCache::OPTION_ENABLED, '1');
        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_enabled', '__return_false');
        $this->assertFalse(AcfFieldsCache::isEnabled());
        remove_filter('dbvc_visual_editor_bricks_acf_fields_cache_enabled', '__return_false');
        update_option(AcfFieldsCache::OPTION_ENABLED, '0');
        add_filter('dbvc_visual_editor_bricks_acf_fields_cache_enabled', '__return_true');
        $this->assertTrue(AcfFieldsCache::isEnabled());
    }

    public function test_settings_wiring_save_path_and_actions(): void
    {
        $groups = DBVC_Visual_Editor_Addon::get_settings_groups();
        $this->assertContains(AcfFieldsCache::OPTION_ENABLED, $groups['performance_bricks']['fields']);
        $meta = DBVC_Visual_Editor_Addon::get_field_meta()[AcfFieldsCache::OPTION_ENABLED];
        $this->assertSame('checkbox', $meta['input']);
        $this->assertStringContainsString('12-hour TTL', $meta['help']);
        $this->assertStringNotContainsString('gate:', $meta['help'], 'the live status is no longer appended to the description');
        $this->assertStringContainsString('gate: bricks_not_loaded', $meta['meta']);
        $this->assertNull($meta['details'], 'no change list until a scan records one');
        $this->assertSame(['bricks-acf-fields-cache-rebuild', 'bricks-acf-fields-cache-verify'], array_column($meta['actions'], 'action'));

        // Enabling schedules the daily verify and flushes (warm-up scheduled); disabling clears both.
        $result = DBVC_Visual_Editor_Addon::save_settings([AcfFieldsCache::OPTION_ENABLED => 'on']);
        $this->assertSame('1', $result['values'][AcfFieldsCache::OPTION_ENABLED]);
        $this->assertNotFalse(wp_next_scheduled(AcfFieldsCache::CRON_VERIFY));
        $this->assertNotFalse(wp_next_scheduled(AcfFieldsCache::CRON_WARM));
        $this->assertSame('enabled', get_option(AcfFieldsCache::OPTION_META)['flushed_by']);

        $result = DBVC_Visual_Editor_Addon::save_settings([]);
        $this->assertSame('0', $result['values'][AcfFieldsCache::OPTION_ENABLED]);
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_VERIFY));
        $this->assertFalse(wp_next_scheduled(AcfFieldsCache::CRON_WARM));

        // Settings-page actions.
        AcfFieldsCache::reset();
        $feedback = DBVC_Visual_Editor_Addon::run_settings_action('bricks-acf-fields-cache-rebuild');
        $this->assertCount(1, $feedback['success']);
        $this->assertSame('settings_rebuild', get_option(AcfFieldsCache::OPTION_META)['flushed_by']);
        $feedback = DBVC_Visual_Editor_Addon::run_settings_action('bricks-acf-fields-cache-verify');
        $this->assertCount(1, $feedback['success']);
        $this->assertNotFalse(wp_next_scheduled(AcfFieldsCache::CRON_VERIFY));
        $feedback = DBVC_Visual_Editor_Addon::run_settings_action('nope');
        $this->assertCount(1, $feedback['error']);

        $status = AcfFieldsCache::status();
        $this->assertSame('bricks_not_loaded', $status['gate']);
        $this->assertFalse($status['transient']);
    }

    // ---------------------------------------------------------------------
    // Field-level change record (changes from the last scan)
    // ---------------------------------------------------------------------

    /**
     * @return array<int, array<string, mixed>>
     */
    private function schema(): array
    {
        return [
            ['key' => 'field_hero', 'name' => 'hero', 'label' => 'Hero', 'type' => 'group', 'parent' => 'group_home', 'sub_fields' => [
                ['key' => 'field_hero_title', 'name' => 'title', 'label' => 'Title', 'type' => 'text', 'parent' => 'field_hero', 'default_value' => 'Welcome'],
                ['key' => 'field_hero_cta', 'name' => 'cta', 'label' => 'CTA', 'type' => 'select', 'parent' => 'field_hero', 'choices' => ['a' => 'A']],
            ], '_bricks_locations' => ['post' => 1]],
            ['key' => 'field_blocks', 'name' => 'blocks', 'label' => 'Blocks', 'type' => 'flexible_content', 'parent' => 'group_home', 'layouts' => [
                'layout_quote' => ['key' => 'layout_quote', 'name' => 'quote', 'label' => 'Quote', 'sub_fields' => [
                    ['key' => 'field_quote_text', 'name' => 'text', 'label' => 'Text', 'type' => 'textarea'],
                ]],
            ]],
            ['key' => 'field_phone', 'name' => 'phone', 'label' => 'Phone', 'type' => 'text', 'parent' => 'group_contact'],
        ];
    }

    public function test_divergence_count_is_by_field_key_so_a_group_inserted_mid_list_counts_only_its_fields(): void
    {
        // 40 top-level fields; a 3-field group lands in the middle.
        $previous = [];
        for ($i = 0; $i < 40; $i++) {
            $previous[] = ['key' => 'field_' . $i, 'name' => 'f' . $i, 'label' => 'F' . $i, 'type' => 'text', 'parent' => 'group_a'];
        }
        $inserted = [];
        for ($i = 0; $i < 3; $i++) {
            $inserted[] = ['key' => 'field_new_' . $i, 'name' => 'n' . $i, 'label' => 'N' . $i, 'type' => 'text', 'parent' => 'group_new'];
        }
        $current = array_merge(array_slice($previous, 0, 10), $inserted, array_slice($previous, 10));

        // By position every field from index 10 on would differ (33); by key only the 3 new ones do.
        $this->assertSame(['differing' => 3, 'reordered' => false], AcfFieldsCache::countDifferingFields($previous, $current));
        $this->assertSame(['differing' => 0, 'reordered' => false], AcfFieldsCache::countDifferingFields($previous, $previous));

        // Only moved: no field differs, the order did.
        $moved = array_merge(array_slice($previous, 1), [$previous[0]]);
        $this->assertSame(['differing' => 0, 'reordered' => true], AcfFieldsCache::countDifferingFields($previous, $moved));

        // The status line reads the stored counts.
        update_option(AcfFieldsCache::OPTION_META, [
            'last_verify_at' => time() - 60, 'last_verify_ok' => false, 'last_verify_differing' => 3, 'last_verify_reordered' => false,
            'last_divergence_at' => time() - 60, 'last_divergence_differing' => 0, 'last_divergence_reordered' => true,
        ], false);
        $line = DBVC_Visual_Editor_Addon::bricks_acf_fields_cache_meta();
        $this->assertStringContainsString('3 field(s) differed (replaced)', $line);
        $this->assertStringContainsString('ago (field order changed) — add a trigger', $line);
    }

    public function test_diff_reports_added_removed_and_changed_fields_by_key_without_values(): void
    {
        $previous = $this->schema();
        $current = $this->schema();
        // Changed: a nested sub-field (its group is not reported as changed).
        $current[0]['sub_fields'][1]['choices'] = ['a' => 'A', 'secret-choice' => 'B'];
        // Added: a top-level field, a nested sub-field and a flexible-content sub-field.
        $current[] = ['key' => 'field_email', 'name' => 'email', 'label' => 'Email', 'type' => 'email', 'parent' => 'group_contact'];
        $current[0]['sub_fields'][] = ['key' => 'field_hero_image', 'name' => 'image', 'label' => 'Image', 'type' => 'image'];
        $current[1]['layouts']['layout_quote']['sub_fields'][] = ['key' => 'field_quote_by', 'name' => 'by', 'label' => 'By', 'type' => 'text'];
        // Removed: a top-level field.
        unset($current[2]);
        $current = array_values($current);

        $diff = AcfFieldsCache::diffFields($previous, $current);

        $this->assertSame(['added' => 3, 'removed' => 1, 'changed' => 3], $diff['totals']);
        $this->assertSame(['field_hero_image', 'field_quote_by', 'field_email'], array_column($diff['added'], 'key'));
        $this->assertSame(['field_phone'], array_column($diff['removed'], 'key'));
        // field_hero and the quote layout's parent gain a child; field_hero_cta's choices changed.
        $changed = array_column($diff['changed'], null, 'key');
        $this->assertSame(['field_hero', 'field_hero_cta', 'field_blocks'], array_keys($changed));
        $this->assertSame(['choices'], $changed['field_hero_cta']['attrs']);
        $this->assertSame(['sub_fields'], $changed['field_hero']['attrs']);
        $this->assertSame(['layouts'], $changed['field_blocks']['attrs']);

        $image = $diff['added'][0];
        $this->assertSame('image', $image['name']);
        $this->assertSame('hero', $image['path']);
        $this->assertSame('group_home', $image['group'], 'nested fields inherit the top-level field group');
        $this->assertSame('blocks › quote', $diff['added'][1]['path']);
        $this->assertSame('group_contact', $diff['removed'][0]['group']);
        $this->assertSame(['key', 'name', 'label', 'path', 'group', 'group_title'], array_keys($diff['removed'][0]));
        $this->assertSame(3, $diff['previous_fields']);
        $this->assertSame(3, $diff['current_fields']);
        $this->assertFalse($diff['reordered']);

        $serialized = serialize($diff);
        $this->assertStringNotContainsString('secret-choice', $serialized, 'attribute values are never recorded');
        $this->assertStringNotContainsString('Welcome', $serialized);

        $this->assertSame(['added' => 0, 'removed' => 0, 'changed' => 0], AcfFieldsCache::diffFields($previous, $this->schema())['totals']);
        $swapped = $this->schema();
        [$swapped[0], $swapped[2]] = [$swapped[2], $swapped[0]];
        $reorder = AcfFieldsCache::diffFields($previous, $swapped);
        $this->assertTrue($reorder['reordered']);
        $this->assertSame(['added' => 0, 'removed' => 0, 'changed' => 0], $reorder['totals']);
    }

    public function test_diff_caps_each_list_but_keeps_true_totals_and_clips_long_strings(): void
    {
        $current = [];
        for ($i = 0; $i < 120; $i++) {
            $current[] = ['key' => 'field_' . $i, 'name' => 'n' . $i, 'type' => 'text'];
        }
        $current[0]['label'] = str_repeat('L', 500);

        $diff = AcfFieldsCache::diffFields([], $current);
        $this->assertSame(120, $diff['totals']['added']);
        $this->assertCount(AcfFieldsCache::CHANGES_CAP, $diff['added']);
        $this->assertSame(50, $diff['cap']);
        $this->assertSame(AcfFieldsCache::CHANGES_STRING_CAP, strlen($diff['added'][0]['label']));

        $small = AcfFieldsCache::diffFields($current, [], 5);
        $this->assertSame(120, $small['totals']['removed']);
        $this->assertCount(5, $small['removed']);

        // The stored record of a 2,000-field rebuild stays small.
        $huge = [];
        for ($i = 0; $i < 2000; $i++) {
            $huge[] = ['key' => 'field_big_' . $i, 'name' => 'big_' . $i, 'label' => str_repeat('x', 80), 'type' => 'text', 'parent' => 'group_' . str_repeat('g', 40)];
        }
        AcfFieldsCache::storeFields([['key' => 'field_a']], 'capture', $huge);
        $this->assertLessThan(40000, strlen(serialize(get_option(AcfFieldsCache::OPTION_META))));
    }

    public function test_rebuild_after_a_fingerprint_mismatch_records_changes_since_the_previous_build(): void
    {
        $previous = $this->schema();
        $this->assertSame('stored', AcfFieldsCache::storeFields($previous, 'capture'));
        $this->assertArrayNotHasKey('last_changes', get_option(AcfFieldsCache::OPTION_META), 'a first build has nothing to compare');

        // Three new fields in the theme's Local JSON: the fingerprint changes (simulated by a salt bump).
        update_option(AcfFieldsCache::OPTION_SALT, 'after-json-change');
        AcfFieldsCache::reset();
        AcfFieldsCache::useSeedContext(true);
        AcfFieldsCache::seed();
        $this->assertSame('miss', AcfFieldsCache::state());

        $current = $previous;
        foreach (['alpha', 'beta', 'gamma'] as $name) {
            $current[] = ['key' => 'field_new_' . $name, 'name' => $name, 'label' => ucfirst($name), 'type' => 'text', 'parent' => 'group_contact'];
        }
        // What Bricks builds at init@10002, which capture() persists.
        wp_cache_set(AcfFieldsCache::bricksCacheKey(), $current, AcfFieldsCache::WP_CACHE_GROUP);
        AcfFieldsCache::capture();
        wp_cache_delete(AcfFieldsCache::bricksCacheKey(), AcfFieldsCache::WP_CACHE_GROUP);
        $this->assertSame('stored', AcfFieldsCache::state());

        $changes = get_option(AcfFieldsCache::OPTION_META)['last_changes'];
        $this->assertSame('rebuild', $changes['scan']);
        $this->assertSame('capture', $changes['source']);
        $this->assertGreaterThan(0, $changes['at']);
        $this->assertSame(['added' => 3, 'removed' => 0, 'changed' => 0], $changes['totals']);
        $this->assertSame(['field_new_alpha', 'field_new_beta', 'field_new_gamma'], array_column($changes['added'], 'key'));
        $this->assertSame(3, $changes['previous_fields']);
        $this->assertSame(6, $changes['current_fields']);

        // A later rebuild with no field-level change does not erase the record.
        update_option(AcfFieldsCache::OPTION_SALT, 'ttl-like-rebuild');
        AcfFieldsCache::reset();
        AcfFieldsCache::useSeedContext(true);
        AcfFieldsCache::seed();
        wp_cache_set(AcfFieldsCache::bricksCacheKey(), $current, AcfFieldsCache::WP_CACHE_GROUP);
        AcfFieldsCache::capture();
        wp_cache_delete(AcfFieldsCache::bricksCacheKey(), AcfFieldsCache::WP_CACHE_GROUP);
        $this->assertSame($changes, get_option(AcfFieldsCache::OPTION_META)['last_changes']);

        // An expired payload (no transient) leaves nothing to diff: nothing new is recorded.
        delete_transient(AcfFieldsCache::transientName());
        AcfFieldsCache::reset();
        AcfFieldsCache::useSeedContext(true);
        AcfFieldsCache::seed();
        wp_cache_set(AcfFieldsCache::bricksCacheKey(), $previous, AcfFieldsCache::WP_CACHE_GROUP);
        AcfFieldsCache::capture();
        wp_cache_delete(AcfFieldsCache::bricksCacheKey(), AcfFieldsCache::WP_CACHE_GROUP);
        $this->assertSame($changes, get_option(AcfFieldsCache::OPTION_META)['last_changes']);
    }

    public function test_verify_divergence_records_changes_as_a_verify_scan(): void
    {
        // verify(true) needs Bricks; on divergence it calls storeFields() with the stored build it compared.
        $stored = $this->schema();
        $fresh = $this->schema();
        $fresh[2]['instructions'] = 'Populated by an acf/load_field filter';
        AcfFieldsCache::storeFields($stored, 'capture');
        AcfFieldsCache::storeFields($fresh, 'verify', AcfFieldsCache::readPayload()['fields']);

        $changes = get_option(AcfFieldsCache::OPTION_META)['last_changes'];
        $this->assertSame('verify', $changes['scan']);
        $this->assertSame(['added' => 0, 'removed' => 0, 'changed' => 1], $changes['totals']);
        $this->assertSame('field_phone', $changes['changed'][0]['key']);
        $this->assertSame(['instructions'], $changes['changed'][0]['attrs']);
    }

    public function test_settings_page_renders_the_meta_line_and_a_collapsed_change_list_escaped(): void
    {
        $previous = $this->schema();
        $current = $previous;
        $current[] = ['key' => 'field_x', 'name' => '<script>alert(1)</script>', 'label' => 'X', 'type' => 'text', 'parent' => 'group_contact'];
        AcfFieldsCache::storeFields($current, 'capture', $previous);

        $details = DBVC_Visual_Editor_Addon::bricks_acf_fields_cache_details();
        $this->assertStringContainsString('Changes from the last scan (rebuild,', $details['summary']);
        $this->assertStringContainsString('1 added, 0 removed, 0 changed', $details['summary']);
        $this->assertSame('Added (1)', $details['sections'][0]['heading']);
        $this->assertStringContainsString('field_x', $details['sections'][0]['items'][0]);
        $this->assertStringContainsString('group: group_contact', $details['sections'][0]['items'][0]);

        $user = self::factory()->user->create(['role' => 'administrator']);
        wp_set_current_user($user);
        $html = $this->renderSettingsPage();

        $this->assertStringContainsString('<details class="dbvc-ve-setting-details"', $html);
        $this->assertDoesNotMatchRegularExpression('/<details[^>]*\sopen/', $html, 'collapsed by default');
        $this->assertStringContainsString('class="description dbvc-ve-setting-meta"', $html);
        $this->assertSame(2, substr_count($html, 'dbvc-ve-setting-meta'), 'one meta line per performance setting');
        $this->assertMatchesRegularExpression('/dbvc-ve-setting-meta[^>]*>Detected: unknown · gate: bricks_not_loaded · built: /u', $html);
        $this->assertStringNotContainsString('<script>alert(1)</script>', $html);
        $this->assertStringContainsString('&lt;script&gt;alert(1)&lt;/script&gt;', $html);

        // The meta line sits under the description, inside the same paragraph, before the details block.
        $descriptionAt = strpos($html, 'and a daily verification that rebuilds and compares.');
        $metaAt = strpos($html, 'dbvc-ve-setting-meta', $descriptionAt);
        $this->assertNotFalse($metaAt);
        $this->assertLessThan(strpos($html, '</p>', $descriptionAt), $metaAt);
        $this->assertLessThan(strpos($html, '<details'), $metaAt);

        // Truncated lists say how many were left out.
        $many = [];
        for ($i = 0; $i < 60; $i++) {
            $many[] = ['key' => 'field_m' . $i, 'name' => 'm' . $i];
        }
        AcfFieldsCache::storeFields($many, 'verify', [['key' => 'field_gone']]);
        $details = DBVC_Visual_Editor_Addon::bricks_acf_fields_cache_details();
        $this->assertStringContainsString('(verify,', $details['summary']);
        $this->assertCount(51, $details['sections'][0]['items']);
        $this->assertSame('…and 10 more (only the first 50 are stored).', end($details['sections'][0]['items']));
    }

    private function renderSettingsPage(): string
    {
        if (! function_exists('submit_button')) {
            require_once ABSPATH . 'wp-admin/includes/template.php';
        }
        $_SERVER['REQUEST_METHOD'] = 'GET';
        ob_start();
        (new \Dbvc\VisualEditor\Admin\SettingsPage())->render();
        return (string) ob_get_clean();
    }
}
