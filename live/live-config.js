/*
 * Settings for the live location page. Every value that may change is here. No logic.
 *
 * DATA_URL also appears in the Content-Security-Policy meta tag of index.html (its origin goes in connect-src) and must be changed in both places.
 * The Google hosts in the policy are the ones Google documents for the Maps JavaScript API; they do not change with the key.
 * scripts/test-live-page.mjs fails if the policy and this file disagree.
 */
(function (root) {
  root.COASTMATE_LIVE_CONFIG = {
    /* The address of the server that returns the trip data (docs/live-page-spec.md). EMPTY until the server exists: with no address the page makes no request and shows
       "Can't reach the server. Trying again." for a link that looks valid. The token is never put in this address; it is sent in a request header. */
    DATA_URL: 'https://jjegpldalxpthcgmhcfh.supabase.co/functions/v1/live-trip',

    /* Google Maps (decided Oct 19 2026). The key is named "CoastMate Live Page Maps" in Google Cloud. It is a public browser key: it sits in this file, which anyone can read. What protects it
       is its restriction in Google Cloud: the Maps JavaScript API only, and only from https://coastmate.ai/* and https://www.coastmate.ai/*. Because of that it does NOT work from localhost or from
       the double-click preview file; there the page shows the simple picture (the preview file is built without the key). The trip token is never sent to Google.
       GOOGLE_MAP_ID is the map ID the marker style (Advanced Markers) needs.
       GOOGLE_MAPS_ENABLED: true means this page uses Google Maps once it has valid trip data. The page asks Google only when it is true and both values below are filled in. Set it to false (or
       empty the key) to go back to the simple picture. scripts/test-live-page.mjs fails if it is true and the key or the map ID is empty. */
    GOOGLE_MAPS_ENABLED: true,
    GOOGLE_MAPS_API_KEY: 'AIzaSyAiNmuN4HIGUM-Ab4IydOoOi2LuaPwCkco',
    GOOGLE_MAP_ID: '5599212816355edcc4adefab',
    /* If Google has not answered within this time the page keeps the drawing. */
    GOOGLE_LOAD_TIMEOUT_MS: 10000,

    /* The out-of-coverage note is shown when the latest position is older than this. */
    STALE_AFTER_MINUTES: 30,

    /* How often the page asks for new data while it is visible. It pauses while the page is hidden and stops when the trip has ended. */
    REFRESH_SECONDS: 30,

    /* What a token must look like before the page will send it anywhere: letters, digits, "-" and "_", 16 to 128 characters. Anything else is treated as an invalid link with no request. */
    TOKEN_PATTERN: '^[A-Za-z0-9_-]{16,128}$',

    /* The footer link. */
    PRIVACY_URL: '/privacy.html',
  };
})(typeof self !== 'undefined' ? self : this);
