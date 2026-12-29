/**
 * Recharge la page toute seule si ses fichiers manquent.
 *
 * Pendant la minute qui suit une mise en ligne, Cloudflare peut servir la page
 * d'une version avec les fichiers d'une autre : le livre ne démarre pas. Ce petit
 * script est dans la page même, il marche donc quand tout le reste a échoué.
 * Essais de plus en plus espacés (environ une minute et demie au total), puis arrêt :
 * jamais de rechargement sans fin.
 */
const SCRIPT = `(function(){
var waits=[1500,4000,8000,15000,25000,30000],key="pgd-reload",planned=false;
function retry(){
  if(planned)return;
  try{
    var s=JSON.parse(sessionStorage.getItem(key)||"null"),now=Date.now();
    if(!s||now-s.t>300000)s={n:0};
    if(s.n>=waits.length)return;
    planned=true;
    setTimeout(function(){
      sessionStorage.setItem(key,JSON.stringify({n:s.n+1,t:Date.now()}));
      location.reload();
    },waits[s.n]);
  }catch(e){}
}
addEventListener("error",function(e){
  var t=e.target,u=t&&(t.src||t.href);
  if(typeof u==="string"&&u.indexOf("/_next/static/")>0)retry();
},true);
addEventListener("load",function(){
  setTimeout(function(){if(!document.documentElement.dataset.viewer)retry()},5000);
});
})()`;

export function SelfHeal() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
