<?php

namespace Dbvc\VisualEditor\MediaManager;

/**
 * Mints the random generation ids the media scan and the media index use.
 *
 * Uses PHP's own randomness, never wp_rand(): the add-on can reach these while its
 * plugin file is still loading, before WordPress includes pluggable.php (#212,
 * open finding OF-2). Mint every generation id here so no caller grows its own copy.
 *
 * An id is its prefix plus 20 lowercase hex characters, the shape
 * MediaScanService::normalizeGeneration() and the index's generation column accept.
 */
final class GenerationIds
{
    /**
     * A scan generation: the namespace for one scan's finding and group refs.
     */
    public const SCAN_PREFIX = 'vmsg_';

    /**
     * A media index generation: the serving or building set of index rows.
     */
    public const INDEX_PREFIX = 'vmig_';

    private const RANDOM_BYTES = 10;

    /**
     * @return string `vmsg_` plus 20 lowercase hex characters.
     */
    public static function scan()
    {
        return self::mint(self::SCAN_PREFIX);
    }

    /**
     * @return string `vmig_` plus 20 lowercase hex characters.
     */
    public static function index()
    {
        return self::mint(self::INDEX_PREFIX);
    }

    /**
     * @param string $prefix
     * @return string
     */
    private static function mint($prefix)
    {
        return $prefix . bin2hex(random_bytes(self::RANDOM_BYTES));
    }
}
