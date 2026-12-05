const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ranks=['A','2','3','4','5','6','7','8','9','10','J','Q','K'], suits=['clubs','diamonds','hearts','spades'];
const games=new Map();
const gameLifetime=24*60*60*1000, maxGames=10000;
function deck(){const d=suits.flatMap(s=>ranks.map(r=>({s,r})));d.push({s:'jokers',r:'red-joker'},{s:'jokers',r:'black-joker'});for(let i=d.length-1;i>0;i--){let j=crypto.randomInt(i+1);[d[i],d[j]]=[d[j],d[i]]}return d}
function draw(g){let c=g.deck.pop();if(c.s==='jokers')c.as=ranks[c.r==='red-joker'?crypto.randomInt(5,13):crypto.randomInt(0,5)];return c}
function score(h){let n=0,a=0;for(const c of h){let r=c.as||c.r;if(r==='A'){n+=11;a++}else n+=Math.min(10,ranks.indexOf(r)+1)}while(n>21&&a){n-=10;a--}return n}
const natural=h=>h.length===2&&score(h)===21;
function end(g,result){g.phase='done';g.result=result;g.stats[result]++}
function stand(g){while(score(g.dealer)<17)g.dealer.push(draw(g));let p=score(g.player),d=score(g.dealer);end(g,d>21||p>d?'win':p===d?'tie':'loss')}
function start(g){g.deck=deck();g.player=[];g.dealer=[];g.phase='play';g.result=null;for(let i=0;i<2;i++){g.player.push(draw(g));g.dealer.push(draw(g))}if(natural(g.player)||natural(g.dealer))end(g,natural(g.player)&&natural(g.dealer)?'tie':natural(g.player)?'win':'loss')}
function view(g){return {player:g.player,dealer:g.phase==='play'?[g.dealer[0],{hidden:true}]:g.dealer,playerScore:score(g.player),dealerScore:score(g.phase==='play'?g.dealer.slice(0,1):g.dealer),phase:g.phase,result:g.result,stats:g.stats}}
function norm(s){return s.toLowerCase().replace(/[^a-z0-9]/g,'')}
function assets(){let map={};const frontend=path.join(__dirname,'../frontend');for(const s of [...suits,'jokers']){const dir=path.join(frontend,s);if(!fs.existsSync(dir))continue;for(const f of fs.readdirSync(dir)){if(!/\.(png|webp|jpe?g|svg|gif)$/i.test(f))continue;const n=norm(path.parse(f).name);for(const r of s==='jokers'?['red-joker','black-joker']:ranks){let word={A:'ace',J:'jack',Q:'queen',K:'king'}[r]||r;let keys=s==='jokers'?[norm(r),norm(r.split('-').reverse().join('-'))]:[r,word,r+'of'+s,word+'of'+s,r+s,word+s,s+r,s+word].map(norm);if(keys.includes(n))map[s+'/'+r]='/blackjack/'+s+'/'+encodeURIComponent(f)}}}return map}
const server=http.createServer((req,res)=>{
res.setHeader('X-Content-Type-Options','nosniff');
res.setHeader('Referrer-Policy','same-origin');
res.setHeader('X-Frame-Options','DENY');
res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
const json=(x,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(x))};
let u;try{u=new URL(req.url,'http://localhost')}catch{return json({error:'Solicitud inválida'},400)}
if(u.pathname==='/'&&(req.method==='GET'||req.method==='HEAD')){res.writeHead(302,{Location:'/blackjack/','Cache-Control':'no-store'});return res.end()}
if(u.pathname==='/blackjack'){res.writeHead(308,{Location:'/blackjack/'});return res.end()}
if(!u.pathname.startsWith('/blackjack/'))return json({error:'No encontrado'},404);
let route=u.pathname.slice('/blackjack'.length);
if(route==='/api/assets'&&req.method==='GET')return json(assets());
if(route==='/api/game'&&req.method==='POST'){
if(req.headers['sec-fetch-site']==='cross-site')return json({error:'Origen no autorizado'},403);
if(req.headers.origin){try{if(new URL(req.headers.origin).host!==req.headers.host)return json({error:'Origen no autorizado'},403)}catch{return json({error:'Origen no autorizado'},403)}}
let action=u.searchParams.get('action');if(!['state','new','hit','stand','reset'].includes(action))return json({error:'Acción inválida'},400);
let id=req.headers.cookie?.match(/(?:^|;\s*)bj=([a-f0-9]{32})(?:;|$)/)?.[1];let g=games.get(id);const now=Date.now();
if(g&&now-g.lastUsed>gameLifetime){games.delete(id);g=null}
if(!g){for(const [key,game] of games)if(now-game.lastUsed>gameLifetime)games.delete(key);if(games.size>=maxGames)return json({error:'Servidor ocupado'},503);id=crypto.randomBytes(16).toString('hex');g={phase:'idle',stats:{win:0,loss:0,tie:0}};games.set(id,g);res.setHeader('Set-Cookie','bj='+id+'; HttpOnly; SameSite=Strict; Path=/blackjack; Max-Age=86400'+(process.env.NODE_ENV==='production'?'; Secure':''))}
g.lastUsed=now;
if(action==='new'&&g.phase!=='play')start(g);else if(action==='hit'&&g.phase==='play'){g.player.push(draw(g));if(score(g.player)>21)end(g,'loss');else if(score(g.player)===21)stand(g)}else if(action==='stand'&&g.phase==='play')stand(g);else if(action==='reset'&&g.phase!=='play'){g.stats={win:0,loss:0,tie:0};g.phase='idle';g.player=[];g.dealer=[];g.result=null}if(!g.player)return json({phase:'idle',player:[],dealer:[],stats:g.stats});return json(view(g))}
if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'Método no permitido'},405);
let p;try{p=decodeURIComponent(route)}catch{return json({error:'Solicitud inválida'},400)}if(p==='/')p='/index.html';if(!/^\/(index\.html|account\.js|partetrasera\.png|assets\/[^/]+\.(png|webp|jpe?g|svg|gif)|(clubs|diamonds|hearts|spades|jokers)\/[^/]+\.(png|webp|jpe?g|svg|gif))$/i.test(p)||p.includes('..'))return json({error:'No encontrado'},404);let f=path.join(__dirname,'../frontend',p);fs.readFile(f,(e,b)=>{if(e){if(e.code!=='ENOENT')console.error('Error al leer archivo estático:',e.code);return json({error:'No encontrado'},404)}res.writeHead(200,{'Content-Type':({'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','png':'image/png','webp':'image/webp','jpg':'image/jpeg','jpeg':'image/jpeg','svg':'image/svg+xml','gif':'image/gif'})[p.split('.').pop().toLowerCase()]});res.end(req.method==='HEAD'?undefined:b)})});
if(require.main===module)server.listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Servidor de blackjack iniciado'));
module.exports={score,deck,draw,natural,start,stand,server};
