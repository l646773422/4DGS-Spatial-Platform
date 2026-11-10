import {SessionDiagnostics} from '../spatial/diagnostics.js';
export const BUILD='2026-11-10-webxr-probe-v1';
export class ProbeState extends SessionDiagnostics{
 constructor(){super(BUILD,'webxr-capability-probe');}
}
