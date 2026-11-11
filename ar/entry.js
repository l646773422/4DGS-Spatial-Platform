import {chooseExperience,experienceUrl} from './experience.js';

const experience=await chooseExperience({search:location.search});
document.body.dataset.experience=experience.mode;
document.body.dataset.experienceReason=experience.reason;
if(experience.mode==='xr')location.replace(experienceUrl(location.href,'xr'));
else await import('./app.js');
