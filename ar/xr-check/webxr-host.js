import {WebXRSessionHost} from '../spatial/webxr-host.js';
import {ProbeRenderer} from './probe-renderer.js';
export class WebXRProbeHost extends WebXRSessionHost{
 constructor(canvas,state,callbacks={}){super(canvas,state,callbacks,{rendererFactory:gl=>new ProbeRenderer(gl),probeDiagnostics:true});}
}
