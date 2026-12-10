// Emits dist/package.json so the Lambda runtime treats the compiled ESM
// output as ES modules (the service package is "type": "module", but the zip
// is built from dist/ alone, so the manifest must be copied alongside).
import { writeFileSync } from 'node:fs';

writeFileSync(new URL('./dist/package.json', import.meta.url), JSON.stringify({ type: 'module' }));
