// The layer is requested before the scene module loads. Both need the same draw path.
export function premiereAccumulation(params,desktop=false){
 return params.get('path')??(desktop?'float':'direct');
}
