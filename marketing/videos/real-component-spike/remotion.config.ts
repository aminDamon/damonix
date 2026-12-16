import path from 'node:path';
import {Config} from '@remotion/cli/config';

// Spike project lives outside the kit and imports app code from src/renderer. Resolve react/remotion
// from the kit's node_modules (the CLI itself runs from there) so React exists exactly once.
// Note: __dirname is NOT reliable here (the config is bundled into a cache dir), so use require.resolve.
const kitModules = path.dirname(path.dirname(require.resolve('react/package.json')));

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);
Config.overrideWebpackConfig((config) => ({
  ...config,
  resolve: {
    ...config.resolve,
    modules: [kitModules, ...(config.resolve?.modules ?? ['node_modules'])],
    alias: {
      ...(config.resolve?.alias ?? {}),
      react: path.join(kitModules, 'react'),
      'react-dom': path.join(kitModules, 'react-dom'),
    },
  },
}));
