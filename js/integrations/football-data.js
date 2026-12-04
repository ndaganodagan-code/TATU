/*
 * TATU: football data adapter.
 *
 * Server side: server/sync.mjs + server/providers/football-data.mjs (chosen
 * provider) write data/fixtures.json; the pages load it and merge it with
 * WP.api.mergeFeed. Without that file the demo runs on sample data.
 *
 * Default 'manual' provider: admins enter fixtures and results by hand in the
 * admin dashboard; every manual result records its source and time and needs
 * admin confirmation before settlement.
 *
 * To connect a trusted data provider, implement the same interface on the
 * server (API keys stay server-side), schedule `syncFixtures` per game week
 * and `syncResults` after kick-off, and write results as UNCONFIRMED with
 * source = provider name. Admin confirmation still gates settlement.
 * Never invent fixtures, scores or live results.
 */
(function (root) {
  const ManualProvider = {
    id: 'manual',
    connected: false,
    async syncFixtures(/* gameWeek */) { return { added: 0, note: 'Manual mode: add fixtures in Admin > Fixtures.' }; },
    async syncResults(/* fixtureIds */) { return { updated: 0, note: 'Manual mode: enter results in Admin > Results.' }; }
  };
  root.WPFootballData = { provider: ManualProvider };
})(typeof window !== 'undefined' ? window : globalThis);
