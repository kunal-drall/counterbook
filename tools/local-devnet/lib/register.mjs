// Node module hooks that let the devnet scripts import @counterbook/sdk straight from its TypeScript
// source (packages/sdk/src) with Node 22's built-in type stripping, without a build step or new
// dependencies. Two things Node's ESM loader doesn't do on its own:
//  - the SDK uses extensionless relative imports ('./chains') and plain JSON imports ('./998.json');
//  - tools/local-devnet has no node_modules, so bare imports ('viem', '@counterbook/sdk') are
//    resolved from packages/sdk, whose node_modules hold the workspace's viem.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SDK_PKG = new URL('../../../packages/sdk/package.json', import.meta.url).href;

function isBare(s) {
  return !s.startsWith('.') && !s.startsWith('/') && !s.startsWith('file:') && !s.startsWith('node:') && !s.startsWith('data:');
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
        for (const suffix of ['.ts', '/index.ts']) {
          const url = new URL(specifier + suffix, context.parentURL);
          if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
        }
      }
      if (isBare(specifier) && context.parentURL !== SDK_PKG) {
        return nextResolve(specifier, { ...context, parentURL: SDK_PKG });
      }
      throw err;
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json')) return nextLoad(url, { ...context, importAttributes: { ...context.importAttributes, type: 'json' } });
    return nextLoad(url, context);
  },
});
