const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const account=require('./account').fromEnvironment(process.env);
const game=require('./game');
const gameApi=account.handler?game.createGameApi(account.pool,account.handler):null;
const ranks=['A','2','3','4','5','6','7','8','9','10','J','Q','K'], suits=['clubs','diamonds','hearts','spades'];
function norm(s){return s.toLowerCase().replace(/[^a-z0-9]/g,'')}
function assets(){let map={};const frontend=path.join(__dirname,'../frontend');for(const s of [...suits,'jokers']){const dir=path.join(frontend,s);if(!fs.existsSync(dir))continue;for(const f of fs.readdirSync(dir)){if(!/\.(png|webp|jpe?g|svg|gif)$/i.test(f))continue;const n=norm(path.parse(f).name);for(const r of s==='jokers'?['red-joker','black-joker']:ranks){let word={A:'ace',J:'jack',Q:'queen',K:'king'}[r]||r;let keys=s==='jokers'?[norm(r),norm(r.split('-').reverse().join('-'))]:[r,word,r+'of'+s,word+'of'+s,r+s,word+s,s+r,s+word].map(norm);if(keys.includes(n))map[s+'/'+r]='/blackjack/'+s+'/'+encodeURIComponent(f)}}}return map}
const server=http.createServer((req,res)=>{
res.setHeader('X-Content-Type-Options','nosniff');
res.setHeader('Referrer-Policy','same-origin');
res.setHeader('X-Frame-Options','DENY');
if(process.env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000');
res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self'; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');
const json=(x,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(x))};
let u;try{u=new URL(req.url,'http://localhost')}catch{return json({error:'Solicitud inválida'},400)}
if(u.pathname==='/api/profile/daily'||u.pathname==='/blackjack/api/game'){
if(!gameApi)return json({error:'Servicio de juego no configurado.'},503);
gameApi(req,res,u.pathname,u.searchParams.get('action'));return;
}
if(['/api/auth/config','/api/auth/login','/api/auth/google','/api/auth/logout','/api/me','/api/profile/wallet'].includes(u.pathname)){
if(!account.handler)return json({error:'Servicio de cuentas no configurado.'},503);
account.handler(req,res,u.pathname);return;
}
if(u.pathname==='/'&&(req.method==='GET'||req.method==='HEAD')){res.writeHead(302,{Location:'/blackjack/','Cache-Control':'no-store'});return res.end()}
if(u.pathname==='/blackjack'){res.writeHead(308,{Location:'/blackjack/'});return res.end()}
if(!u.pathname.startsWith('/blackjack/'))return json({error:'No encontrado'},404);
let route=u.pathname.slice('/blackjack'.length);
if(route==='/api/assets'&&req.method==='GET')return json(assets());
if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'Método no permitido'},405);
let p;try{p=decodeURIComponent(route)}catch{return json({error:'Solicitud inválida'},400)}if(p==='/')p='/index.html';if(!/^\/(index\.html|account\.js|partetrasera\.png|assets\/[^/]+\.(png|webp|jpe?g|svg|gif)|(clubs|diamonds|hearts|spades|jokers)\/[^/]+\.(png|webp|jpe?g|svg|gif))$/i.test(p)||p.includes('..'))return json({error:'No encontrado'},404);let f=path.join(__dirname,'../frontend',p);fs.readFile(f,(e,b)=>{if(e){if(e.code!=='ENOENT')console.error('Error al leer archivo estático:',e.code);return json({error:'No encontrado'},404)}res.writeHead(200,{'Content-Type':({'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','png':'image/png','webp':'image/webp','jpg':'image/jpeg','jpeg':'image/jpeg','svg':'image/svg+xml','gif':'image/gif'})[p.split('.').pop().toLowerCase()]});res.end(req.method==='HEAD'?undefined:b)})});
if(require.main===module){if(account.error){console.error(account.error);process.exitCode=1}else game.initialize(account.pool).then(()=>server.listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Servidor de blackjack iniciado'))).catch(async error=>{console.error('[database] No se pudieron preparar las tablas del juego:',error.code||error.name);await account.pool.end();process.exitCode=1})}
module.exports={...game,server};
