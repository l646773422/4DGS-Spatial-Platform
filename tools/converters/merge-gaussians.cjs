'use strict';

/**
 * Clean-Room 3DGS Mass-Preserved Moment-Matching Merging module (Node.js entry).
 * Re-exports the single source-of-truth implementation in `ar/viewer/moment-merge-core.js`
 * so offline `.gsseq` converters and the live WebGL2 viewer execute identical math.
 */
module.exports = require('../../ar/viewer/moment-merge-core.js');
