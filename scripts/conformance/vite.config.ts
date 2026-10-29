// The normal dev config without file watching, so edits elsewhere in the checkout (other
// work, other agents) don't reload the server halfway through a conformance run.
import base from '../../vite.config.ts';

export default { ...base, server: { ...base.server, watch: null, hmr: false } };
