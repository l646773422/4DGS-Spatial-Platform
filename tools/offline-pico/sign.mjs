import {generateKeyPairSync,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const [action,keyPath,manifest,signature,publicPath]=process.argv.slice(2);
const passphrase=process.env.LUMINA_STORE_PASS;
if(action==='init'){
 const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 writeFileSync(keyPath,privateKey.export({type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase}),
  {flag:'wx',mode:0o600});
}else{
 if(action==='sign'||action==='public'){
  const privateKey=createPrivateKey({key:readFileSync(keyPath),passphrase});
  writeFileSync(publicPath,createPublicKey(privateKey).export({type:'spki',format:'der'}));
  if(action==='sign')writeFileSync(signature,sign('sha256',readFileSync(manifest),privateKey));
 }else if(action==='verify'){
  const key=createPublicKey({key:readFileSync(publicPath),format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1'||
     !verify('sha256',readFileSync(manifest),key,readFileSync(signature)))throw Error('Invalid content signature');
 }else throw Error('Unknown signing action');
}
