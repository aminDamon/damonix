// Guards the self-hosted auto-update feed (electron-builder.yml `publish.url: ${env.DAMON_UPDATE_URL}`).
// electron-builder has no fallback for an unset env var in a YAML interpolation — it just leaves `url` empty,
// which would silently ship a build that can never find updates. Fail fast here instead, before packaging.
if (!process.env.DAMON_UPDATE_URL) {
  console.error(
    '[check-update-url] DAMON_UPDATE_URL is not set.\n' +
      '  electron-builder.yml reads the auto-update feed URL from this env var at build time.\n' +
      '  Set it before building, e.g.:\n' +
      '    DAMON_UPDATE_URL=https://updates.example.com/damonix/prod npm run build   (production)\n' +
      '    DAMON_UPDATE_URL=https://updates.example.com/damonix/dev  npm run build   (dev/staging)\n'
  );
  process.exit(1);
}
