<?php

namespace Dbvc\VisualEditor\Admin;

if (! defined('WPINC')) {
    die;
}

final class SettingsPage
{
    private const PAGE_SLUG = 'dbvc-visual-editor';
    private const NONCE_ACTION = 'dbvc_visual_editor_settings_action';
    private const NONCE_NAME = 'dbvc_visual_editor_settings_nonce';

    /**
     * @return void
     */
    public function register()
    {
        add_action('admin_menu', [$this, 'registerMenu'], 20);
    }

    /**
     * @return void
     */
    public function registerMenu()
    {
        add_submenu_page(
            'dbvc-export',
            __('Visual Editor Settings', 'dbvc'),
            __('Visual Editor', 'dbvc'),
            'manage_options',
            self::PAGE_SLUG,
            [$this, 'render']
        );
    }

    /**
     * @return void
     */
    public function render()
    {
        if (! current_user_can('manage_options')) {
            wp_die(esc_html__('You do not have permission to manage Visual Editor settings.', 'dbvc'));
        }

        $feedback = [
            'success' => [],
            'error' => [],
        ];

        // R5.later-perf-b: nonce-checked GET actions rendered from field meta `actions`.
        if (isset($_GET['dbvc_ve_action'], $_GET['_wpnonce']) && $_SERVER['REQUEST_METHOD'] === 'GET') {
            $action = sanitize_key(wp_unslash($_GET['dbvc_ve_action']));

            if (! wp_verify_nonce(sanitize_text_field(wp_unslash($_GET['_wpnonce'])), 'dbvc_ve_action_' . $action)) {
                $feedback['error'][] = __('The action could not be run because the security check failed.', 'dbvc');
            } elseif (class_exists('\DBVC_Visual_Editor_Addon')) {
                $result = \DBVC_Visual_Editor_Addon::run_settings_action($action);
                $feedback['success'] = array_merge($feedback['success'], array_map('sanitize_text_field', (array) ($result['success'] ?? [])));
                $feedback['error'] = array_merge($feedback['error'], array_map('sanitize_text_field', (array) ($result['error'] ?? [])));
            }
        }

        if ($_SERVER['REQUEST_METHOD'] === 'POST') {
            if (
                ! isset($_POST[self::NONCE_NAME])
                || ! wp_verify_nonce(sanitize_text_field(wp_unslash($_POST[self::NONCE_NAME])), self::NONCE_ACTION)
            ) {
                $feedback['error'][] = __('Visual Editor settings could not be saved because the security check failed.', 'dbvc');
            } elseif (class_exists('\DBVC_Visual_Editor_Addon')) {
                $result = \DBVC_Visual_Editor_Addon::save_settings((array) $_POST);
                foreach ((array) ($result['errors'] ?? []) as $error) {
                    $feedback['error'][] = sanitize_text_field((string) $error);
                }

                if (empty($feedback['error'])) {
                    $feedback['success'][] = __('Visual Editor settings saved.', 'dbvc');
                }
            } else {
                $feedback['error'][] = __('Visual Editor settings module unavailable.', 'dbvc');
            }
        }

        $settings = class_exists('\DBVC_Visual_Editor_Addon') ? \DBVC_Visual_Editor_Addon::get_all_settings() : [];
        $groups = class_exists('\DBVC_Visual_Editor_Addon') ? \DBVC_Visual_Editor_Addon::get_settings_groups() : [];
        $field_meta = class_exists('\DBVC_Visual_Editor_Addon') ? \DBVC_Visual_Editor_Addon::get_field_meta() : [];
        $enabled = isset($settings[\DBVC_Visual_Editor_Addon::OPTION_ENABLED])
            ? (string) $settings[\DBVC_Visual_Editor_Addon::OPTION_ENABLED]
            : '0';
        ?>
        <div class="wrap">
            <h1><?php esc_html_e('Visual Editor Settings', 'dbvc'); ?></h1>
            <p class="description"><?php esc_html_e('Configure the DBVC Visual Editor runtime, toolbar global fields, and frontend content visibility exclusions.', 'dbvc'); ?></p>

            <?php $this->renderFeedback($feedback); ?>

            <form method="post" action="">
                <?php wp_nonce_field(self::NONCE_ACTION, self::NONCE_NAME); ?>

                <?php if (! empty($groups) && ! empty($field_meta)) : ?>
                    <?php foreach ($groups as $group) : ?>
                        <?php
                        $group_label = isset($group['label']) ? (string) $group['label'] : '';
                        $group_fields = isset($group['fields']) && is_array($group['fields']) ? $group['fields'] : [];
                        ?>
                        <section class="card" style="max-width: 900px;">
                            <?php if ($group_label !== '') : ?>
                                <h2><?php echo esc_html($group_label); ?></h2>
                            <?php endif; ?>
                            <?php $this->renderFields($group_fields, $field_meta, $settings); ?>
                        </section>
                    <?php endforeach; ?>
                <?php else : ?>
                    <p><?php esc_html_e('Visual Editor settings metadata unavailable.', 'dbvc'); ?></p>
                <?php endif; ?>

                <?php submit_button(__('Save Visual Editor Settings', 'dbvc')); ?>
            </form>

            <p>
                <small class="description">
                    <?php
                    echo esc_html(
                        $enabled === '1'
                            ? __('Enabled. Authorized users can toggle frontend edit mode from the admin bar on supported Bricks pages.', 'dbvc')
                            : __('Disabled. No frontend markers, overlay assets, or Visual Editor REST runtime will load.', 'dbvc')
                    );
                    ?>
                </small>
            </p>
        </div>
        <?php
    }

    /**
     * @param array<string, array<int, string>> $feedback
     * @return void
     */
    private function renderFeedback(array $feedback)
    {
        foreach ((array) ($feedback['success'] ?? []) as $message) {
            ?>
            <div class="notice notice-success is-dismissible"><p><?php echo esc_html((string) $message); ?></p></div>
            <?php
        }

        foreach ((array) ($feedback['error'] ?? []) as $message) {
            ?>
            <div class="notice notice-error"><p><?php echo esc_html((string) $message); ?></p></div>
            <?php
        }
    }

    /**
     * @param array<int, string>                 $field_keys
     * @param array<string, array<string, mixed>> $field_meta_index
     * @param array<string, string>              $settings
     * @return void
     */
    private function renderFields(array $field_keys, array $field_meta_index, array $settings)
    {
        foreach ($field_keys as $field_key) {
            $field_key = (string) $field_key;
            if (! isset($field_meta_index[$field_key])) {
                continue;
            }

            $field_meta = $field_meta_index[$field_key];
            $field_value = isset($settings[$field_key]) ? (string) $settings[$field_key] : '';
            $this->renderField($field_key, $field_meta, $field_value);
        }
    }

    /**
     * Small nonce'd action links declared in field meta as
     * `actions => [ [ 'action' => slug, 'label' => text ], … ]`.
     *
     * @param array<string, mixed> $field_meta
     * @return void
     */
    private function renderActions(array $field_meta)
    {
        $actions = isset($field_meta['actions']) && is_array($field_meta['actions']) ? $field_meta['actions'] : [];

        if ($actions === []) {
            return;
        }

        $base = admin_url('admin.php?page=' . self::PAGE_SLUG);
        ?>
        <br>
        <?php foreach ($actions as $action) :
            if (! is_array($action) || empty($action['action']) || empty($action['label'])) {
                continue;
            }
            $slug = sanitize_key((string) $action['action']);
            $url = wp_nonce_url(add_query_arg('dbvc_ve_action', $slug, $base), 'dbvc_ve_action_' . $slug);
            ?>
            <a class="button button-small" href="<?php echo esc_url($url); ?>"><?php echo esc_html((string) $action['label']); ?></a>
        <?php endforeach;
    }

    /**
     * Optional live-status line declared in field meta as `meta => string`,
     * rendered small, directly under the description. Plain text, escaped.
     *
     * @param array<string, mixed> $field_meta
     * @return void
     */
    private function renderMeta(array $field_meta)
    {
        $meta = isset($field_meta['meta']) && is_scalar($field_meta['meta']) ? (string) $field_meta['meta'] : '';

        if ($meta === '') {
            return;
        }
        ?>
        <span class="description dbvc-ve-setting-meta" style="display:block;margin-top:4px;font-size:11px;line-height:1.5;color:#646970;"><?php echo esc_html($meta); ?></span>
        <?php
    }

    /**
     * Optional collapsible block declared in field meta as
     * `details => [ 'summary' => text, 'intro' => text, 'sections' => [ [ 'heading' => text, 'items' => [ text, … ] ], … ], 'footer' => text ]`.
     * Native <details>, collapsed by default; every string is escaped.
     *
     * @param array<string, mixed> $field_meta
     * @return void
     */
    private function renderDetails(array $field_meta)
    {
        $details = isset($field_meta['details']) && is_array($field_meta['details']) ? $field_meta['details'] : [];
        $summary = isset($details['summary']) && is_scalar($details['summary']) ? (string) $details['summary'] : '';

        if ($summary === '') {
            return;
        }

        $intro = isset($details['intro']) && is_scalar($details['intro']) ? (string) $details['intro'] : '';
        $footer = isset($details['footer']) && is_scalar($details['footer']) ? (string) $details['footer'] : '';
        $sections = isset($details['sections']) && is_array($details['sections']) ? $details['sections'] : [];
        ?>
        <details class="dbvc-ve-setting-details" style="margin:-6px 0 12px 24px;font-size:12px;color:#50575e;">
            <summary style="cursor:pointer;"><?php echo esc_html($summary); ?></summary>
            <?php if ($intro !== '') : ?>
                <p style="margin:6px 0;font-size:12px;"><?php echo esc_html($intro); ?></p>
            <?php endif; ?>
            <?php foreach ($sections as $section) :
                if (! is_array($section)) {
                    continue;
                }
                $heading = isset($section['heading']) && is_scalar($section['heading']) ? (string) $section['heading'] : '';
                $items = isset($section['items']) && is_array($section['items']) ? $section['items'] : [];
                ?>
                <?php if ($heading !== '') : ?>
                    <p style="margin:8px 0 2px;font-size:12px;"><strong><?php echo esc_html($heading); ?></strong></p>
                <?php endif; ?>
                <?php if ($items !== []) : ?>
                    <ul style="margin:0 0 0 18px;list-style:disc;">
                        <?php foreach ($items as $item) :
                            if (! is_scalar($item)) {
                                continue;
                            }
                            ?>
                            <li style="margin:0;"><code style="font-size:11px;background:none;padding:0;"><?php echo esc_html((string) $item); ?></code></li>
                        <?php endforeach; ?>
                    </ul>
                <?php endif; ?>
            <?php endforeach; ?>
            <?php if ($footer !== '') : ?>
                <p style="margin:6px 0;font-size:12px;"><?php echo esc_html($footer); ?></p>
            <?php endif; ?>
        </details>
        <?php
    }

    /**
     * @param string               $field_key
     * @param array<string, mixed> $field_meta
     * @param string               $field_value
     * @return void
     */
    private function renderField($field_key, array $field_meta, $field_value)
    {
        $field_label = isset($field_meta['label']) ? (string) $field_meta['label'] : $field_key;
        $field_help = isset($field_meta['help']) ? (string) $field_meta['help'] : '';
        $field_id = 'dbvc-ve-setting-' . sanitize_html_class($field_key);
        $input_type = isset($field_meta['input']) ? (string) $field_meta['input'] : 'text';

        if ($input_type === 'checkbox') {
            ?>
            <p>
                <label>
                    <input type="checkbox" id="<?php echo esc_attr($field_id); ?>" name="<?php echo esc_attr($field_key); ?>" value="1" <?php checked($field_value, '1'); ?> />
                    <?php echo esc_html($field_label); ?>
                </label>
                <?php if ($field_help !== '') : ?>
                    <br><small class="description"><?php echo esc_html($field_help); ?></small>
                <?php endif; ?>
                <?php $this->renderMeta($field_meta); ?>
                <?php $this->renderActions($field_meta); ?>
            </p>
            <?php
            $this->renderDetails($field_meta);
            return;
        }

        if ($input_type === 'textarea') {
            ?>
            <p>
                <label for="<?php echo esc_attr($field_id); ?>"><strong><?php echo esc_html($field_label); ?></strong></label><br>
                <textarea id="<?php echo esc_attr($field_id); ?>" name="<?php echo esc_attr($field_key); ?>" rows="<?php echo esc_attr((string) ($field_meta['rows'] ?? '3')); ?>" class="large-text code"><?php echo esc_textarea($field_value); ?></textarea>
                <?php if ($field_help !== '') : ?>
                    <br><small class="description"><?php echo esc_html($field_help); ?></small>
                <?php endif; ?>
                <?php $this->renderMeta($field_meta); ?>
            </p>
            <?php
            $this->renderDetails($field_meta);
            return;
        }

        ?>
        <p>
            <label for="<?php echo esc_attr($field_id); ?>"><strong><?php echo esc_html($field_label); ?></strong></label><br>
            <input type="text" id="<?php echo esc_attr($field_id); ?>" name="<?php echo esc_attr($field_key); ?>" value="<?php echo esc_attr($field_value); ?>" class="regular-text" />
            <?php if ($field_help !== '') : ?>
                <br><small class="description"><?php echo esc_html($field_help); ?></small>
            <?php endif; ?>
            <?php $this->renderMeta($field_meta); ?>
        </p>
        <?php
        $this->renderDetails($field_meta);
    }
}
