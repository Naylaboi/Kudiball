const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json({ verify: (req,res,buf)=>{ req.rawBody = buf; } }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const JWT_SECRET = process.env.JWT_SECRET || 'kudiball-secret-change-this';
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY || '';
const PAYSTACK_PUBLIC = process.env.PAYSTACK_PUBLIC_KEY || 'pk_test_5a2389c305f35bd971a67f293454fbef4fd53c45';
const ODDS_API_KEY = process.env.ODDS_API_KEY || 'bd44d00b0ac71755a270bc41ae146d98';
const ODDS_SPORTS = ['soccer_epl','soccer_spain_la_liga','soccer_italy_serie_a','soccer_germany_bundesliga','soccer_france_ligue_one','soccer_uefa_champs_league'];
const LEAGUE_NAMES = {'soccer_epl':'EPL','soccer_spain_la_liga':'LaLiga','soccer_italy_serie_a':'Serie A','soccer_germany_bundesliga':'Bundesliga','soccer_france_ligue_one':'Ligue 1','soccer_uefa_champs_league':'UCL'};
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const BANK_CODES = {'Opay':'999992','PalmPay':'999991','Moniepoint':'505382','GTBank':'058','Access Bank':'044','First Bank':'011','UBA':'033'};
function makeInvoiceId(){ return 'KB-INV-'+new Date().getFullYear()+'-'+String(Date.now()).slice(-6); }

async function initDB(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, name VARCHAR(100) NOT NULL, phone VARCHAR(20) UNIQUE NOT NULL, password VARCHAR(200) NOT NULL, created_at TIMESTAMP DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS wallets (user_id INT PRIMARY KEY REFERENCES users(id), balance NUMERIC DEFAULT 0, bonus NUMERIC DEFAULT 200, updated_at TIMESTAMP DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS transactions (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id), type VARCHAR(20), amount NUMERIC, status VARCHAR(20) DEFAULT 'pending', created_at TIMESTAMP DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS bets (id SERIAL PRIMARY KEY, user_id INT REFERENCES users(id), picks TEXT, stake NUMERIC, odds NUMERIC, potential_win NUMERIC, status VARCHAR(20) DEFAULT 'pending', created_at TIMESTAMP DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS matches (id SERIAL PRIMARY KEY, league VARCHAR(50), home VARCHAR(100), away VARCHAR(100), time VARCHAR(100), is_live BOOLEAN DEFAULT false, home_score INT DEFAULT 0, away_score INT DEFAULT 0, odd1 NUMERIC, oddx NUMERIC, odd2 NUMERIC, active BOOLEAN DEFAULT true);
  `);
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS external_id VARCHAR(100)`);
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS commence_time TIMESTAMP`);
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reference VARCHAR(100)`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS email VARCHAR(200)`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS account_name VARCHAR(200)`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bank VARCHAR(50)`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS account_number VARCHAR(20)`);
  await pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(50)`);
  const c = await pool.query(`SELECT COUNT(*) FROM matches`);
  if(parseInt(c.rows[0].count)===0){
    await pool.query(`INSERT INTO matches (league,home,away,time,is_live,odd1,oddx,odd2) VALUES ('EPL','Arsenal','Chelsea','Today 5:30 PM',false,2.10,3.40,3.10),('EPL','Man City','Liverpool','LIVE 67''',true,1.85,3.80,4.20),('LaLiga','Real Madrid','Barcelona','Tomorrow 7:00 PM',false,2.30,3.30,2.90),('NPFL','Enyimba','Kano Pillars','Today 4:00 PM',false,1.95,3.10,3.60)`);
  }
  console.log('DB ready');
}
initDB();

async function fetchRealOdds(){
  if(!ODDS_API_KEY) return {ok:false};
  let total=0;
  try{
    for(let sport of ODDS_SPORTS){
      let url = `https://api.the-odds-api.com/v4/sports/${sport}/odds/?apiKey=${ODDS_API_KEY}&regions=uk,eu&markets=h2h&oddsFormat=decimal&dateFormat=iso`;
      let res = await fetch(url);
      if(!res.ok) continue;
      let games = await res.json();
      for(let g of games){
        let book = g.bookmakers && g.bookmakers[0]; if(!book) continue;
        let market = book.markets.find(m=>m.key==='h2h'); if(!market) continue;
        let o1 = market.outcomes.find(o=>o.name===g.home_team)?.price;
        let o2 = market.outcomes.find(o=>o.name===g.away_team)?.price;
        let ox = market.outcomes.find(o=>o.name==='Draw')?.price;
        if(!o1||!o2||!ox) continue;
        let league = LEAGUE_NAMES[sport]||sport;
        let kickoff = new Date(g.commence_time); let now=new Date();
        let isLive = kickoff<=now && kickoff > new Date(now.getTime()-2*60*60*1000);
        let timeText = isLive ? 'LIVE' : kickoff.toLocaleString('en-NG',{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
        let existing = await pool.query(`SELECT id FROM matches WHERE external_id=$1`,[g.id]);
        if(!existing.rows.length) existing = await pool.query(`SELECT id FROM matches WHERE home=$1 AND away=$2 AND external_id IS NULL`,[g.home_team,g.away_team]);
        if(existing.rows.length){
          await pool.query(`UPDATE matches SET league=$1,odd1=$2,oddx=$3,odd2=$4,time=$5,is_live=$6,commence_time=$7,external_id=$8,active=true,updated_at=NOW() WHERE id=$9`,[league,o1,ox,o2,timeText,isLive,kickoff,g.id,existing.rows[0].id]);
        } else {
          await pool.query(`INSERT INTO matches (league,home,away,time,is_live,odd1,oddx,odd2,active,external_id,commence_time) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10)`,[league,g.home_team,g.away_team,timeText,isLive,o1,ox,o2,g.id,kickoff]);
        }
        total++;
      }
    }
    if(total>0) await pool.query(`UPDATE matches SET active=false WHERE external_id IS NULL AND league != 'NPFL'`);
    console.log('Real odds updated', total); return {ok:true,total};
  }catch(e){ console.log('fetchRealOdds error',e.message); return {ok:false,error:e.message}; }
}
setTimeout(fetchRealOdds,5000);
setInterval(fetchRealOdds,2*60*60*1000);
app.get('/api/admin/refresh-odds', async (req,res)=>{ res.json(await fetchRealOdds()); });

function auth(req,res,next){
  const h = req.headers.authorization;
  if(!h) return res.status(401).json({error:'No token'});
  try{ req.user = jwt.verify(h.split(' ')[1], JWT_SECRET); next(); }
  catch(e){ return res.status(401).json({error:'Invalid token'}); }
}

app.post('/api/signup', async (req,res)=>{
  const {name, phone, password} = req.body;
  if(!name||!phone||!password) return res.status(400).json({error:'Missing fields'});
  try{
    const hash = await bcrypt.hash(password,10);
    const u = await pool.query(`INSERT INTO users (name,phone,password) VALUES ($1,$2,$3) RETURNING id,name,phone`,[name,phone,hash]);
    await pool.query(`INSERT INTO wallets (user_id,balance,bonus) VALUES ($1,0,200)`,[u.rows[0].id]);
    const token = jwt.sign({id:u.rows[0].id, phone}, JWT_SECRET);
    res.json({token, user:u.rows[0]});
  }catch(e){ res.status(400).json({error:'Phone already exists'}); }
});
app.post('/api/login', async (req,res)=>{
  const {phone,password}=req.body;
  const u = await pool.query(`SELECT * FROM users WHERE phone=$1`,[phone]);
  if(!u.rows[0]) return res.status(400).json({error:'User not found'});
  const ok = await bcrypt.compare(password, u.rows[0].password);
  if(!ok) return res.status(400).json({error:'Wrong password'});
  const token = jwt.sign({id:u.rows[0].id, phone}, JWT_SECRET);
  res.json({token, user:{id:u.rows[0].id, name:u.rows[0].name, phone}});
});
app.get('/api/me', auth, async (req,res)=>{
  const u = await pool.query(`SELECT id,name,phone FROM users WHERE id=$1`,[req.user.id]);
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  res.json({user:u.rows[0], wallet:w.rows[0]});
});
app.get('/api/matches', async (req,res)=>{
  const m = await pool.query(`SELECT * FROM matches WHERE active=true ORDER BY commence_time NULLS LAST, id`);
  res.json(m.rows);
});
app.post('/api/bet', auth, async (req,res)=>{
  const {picks, stake, odds} = req.body;
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  if(parseFloat(w.rows[0].balance) < stake) return res.status(400).json({error:'Balance no reach'});
  const potential = stake * odds;
  await pool.query(`UPDATE wallets SET balance = balance - $1 WHERE user_id=$2`,[stake, req.user.id]);
  const b = await pool.query(`INSERT INTO bets (user_id,picks,stake,odds,potential_win) VALUES ($1,$2,$3,$4,$5) RETURNING *`,[req.user.id, picks, stake, odds, potential]);
  res.json(b.rows[0]);
});
app.get('/api/bets', auth, async (req,res)=>{
  const b = await pool.query(`SELECT * FROM bets WHERE user_id=$1 ORDER BY id DESC`,[req.user.id]);
  res.json(b.rows);
});

app.post('/api/paystack/resolve-account', auth, async (req,res)=>{
  const {account, bank} = req.body;
  if(!account || String(account).length!==10) return res.status(400).json({error:'Account must be 10 digits'});
  let code = BANK_CODES[bank];
  if(!code) return res.status(400).json({error:'Select bank'});
  if(!PAYSTACK_SECRET) return res.status(500).json({error:'Paystack secret never set'});
  try{
    let r = await fetch(`https://api.paystack.co/bank/resolve?account_number=${account}&bank_code=${code}`,{headers:{'Authorization':'Bearer '+PAYSTACK_SECRET}});
    let data = await r.json();
    if(!data.status) return res.status(400).json({error:'Account not found. Check number + bank.'});
    res.json({ok:true, account_name:data.data.account_name, account_number:data.data.account_number, bank});
  }catch(e){ res.status(500).json({error:e.message}); }
});
app.get('/api/transactions', auth, async (req,res)=>{
  const t = await pool.query(`SELECT * FROM transactions WHERE user_id=$1 ORDER BY id DESC LIMIT 50`,[req.user.id]);
  res.json(t.rows);
});
app.get('/api/invoice/:id', auth, async (req,res)=>{
  const t = await pool.query(`SELECT t.*, u.name, u.phone FROM transactions t JOIN users u ON u.id=t.user_id WHERE t.invoice_id=$1 AND t.user_id=$2`,[req.params.id, req.user.id]);
  if(!t.rows.length) return res.status(404).json({error:'Invoice not found'});
  res.json(t.rows[0]);
});

app.post('/api/paystack/init', auth, async (req,res)=>{
  const {amount, email} = req.body;
  if(!amount || amount < 200) return res.status(400).json({error:'Min deposit ₦200'});
  if(!PAYSTACK_SECRET) return res.status(500).json({error:'Paystack secret key never set for Render'});
  try{
    const u = await pool.query(`SELECT * FROM users WHERE id=$1`,[req.user.id]);
    const userEmail = email || (u.rows[0].phone.replace(/^0/,'234') + '@kudiball.net.ng');
    const reference = 'KB-' + req.user.id + '-' + Date.now();
    const invoiceId = makeInvoiceId();
    await pool.query(`INSERT INTO transactions (user_id,type,amount,status,reference,email,invoice_id,bank) VALUES ($1,'deposit',$2,'pending',$3,$4,$5,'Paystack')`,[req.user.id, amount, reference, userEmail, invoiceId]);
    const r = await fetch('https://api.paystack.co/transaction/initialize',{
      method:'POST',
      headers:{'Authorization':'Bearer '+PAYSTACK_SECRET,'Content-Type':'application/json'},
      body: JSON.stringify({email:userEmail, amount: Math.round(amount*100), reference, callback_url:'https://naylaboi.github.io/Kudiball/dashboard.html?paystack=success'})
    });
    const data = await r.json();
    if(!data.status) return res.status(400).json({error:data.message||'Paystack init fail'});
    res.json({ok:true, authorization_url:data.data.authorization_url, reference, invoice_id:invoiceId, publicKey:PAYSTACK_PUBLIC});
  }catch(e){ res.status(500).json({error:e.message}); }
});
app.get('/api/paystack/verify/:reference', auth, async (req,res)=>{
  const {reference} = req.params;
  if(!PAYSTACK_SECRET) return res.status(500).json({error:'Paystack secret never set'});
  try{
    const r = await fetch(`https://api.paystack.co/transaction/verify/${reference}`,{headers:{'Authorization':'Bearer '+PAYSTACK_SECRET}});
    const data = await r.json();
    if(!data.status || data.data.status !== 'success') return res.json({ok:false, status:data.data?.status||'failed'});
    const t = await pool.query(`SELECT * FROM transactions WHERE reference=$1`,[reference]);
    if(!t.rows.length) return res.status(404).json({error:'Transaction not found'});
    if(t.rows[0].status === 'completed') return res.json({ok:true, already:true, amount:t.rows[0].amount, invoice_id:t.rows[0].invoice_id});
    const amount = data.data.amount / 100;
    await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[amount, t.rows[0].user_id]);
    await pool.query(`UPDATE transactions SET status='completed', invoice_id=COALESCE(invoice_id,$1) WHERE reference=$2`,[t.rows[0].invoice_id || makeInvoiceId(), reference]);
    res.json({ok:true, amount, invoice_id:t.rows[0].invoice_id});
  }catch(e){ res.status(500).json({error:e.message}); }
});
app.post('/api/paystack/webhook', async (req,res)=>{
  try{
    const hash = crypto.createHmac('sha512', PAYSTACK_SECRET).update(req.rawBody).digest('hex');
    if(hash !== req.headers['x-paystack-signature']) return res.status(401).send('Invalid signature');
    const event = req.body;
    if(event.event === 'charge.success'){
      const reference = event.data.reference;
      const t = await pool.query(`SELECT * FROM transactions WHERE reference=$1`,[reference]);
      if(t.rows.length && t.rows[0].status !== 'completed'){
        const amount = event.data.amount / 100;
        await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[amount, t.rows[0].user_id]);
        await pool.query(`UPDATE transactions SET status='completed', invoice_id=COALESCE(invoice_id,$1) WHERE reference=$2`,[t.rows[0].invoice_id || makeInvoiceId(), reference]);
      }
    }
    res.sendStatus(200);
  }catch(e){ res.sendStatus(200); }
});
app.post('/api/deposit', auth, async (req,res)=>{
  const {amount} = req.body;
  if(amount < 200) return res.status(400).json({error:'Min deposit ₦200'});
  await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[amount, req.user.id]);
  await pool.query(`INSERT INTO transactions (user_id,type,amount,status,invoice_id,bank) VALUES ($1,'deposit',$2,'completed',$3,'Paystack')`,[req.user.id, amount, makeInvoiceId()]);
  res.json({ok:true});
});
app.post('/api/withdraw', auth, async (req,res)=>{
  const {amount, account, bank, account_name} = req.body;
  if(amount < 500) return res.status(400).json({error:'Min withdraw ₦500'});
  if(!account || String(account).length!==10) return res.status(400).json({error:'Account must be 10 digits'});
  if(!account_name) return res.status(400).json({error:'Verify account name first — type account, wait for name to show.'});
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  if(parseFloat(w.rows[0].balance) < amount) return res.status(400).json({error:'Balance no reach'});
  const invoiceId = makeInvoiceId();
  await pool.query(`UPDATE wallets SET balance = balance - $1 WHERE user_id=$2`,[amount, req.user.id]);
  await pool.query(`INSERT INTO transactions (user_id,type,amount,status,reference,account_name,bank,account_number,invoice_id) VALUES ($1,'withdraw',$2,'pending',$3,$4,$5,$6,$7)`,[req.user.id, amount, 'WD-'+Date.now(), account_name, bank, account, invoiceId]);
  res.json({ok:true, invoice_id:invoiceId, account_name, message:'Withdraw pending, go enter in 2 mins to 1 hour'});
});

// --- ADMIN ---
function adminAuth(req,res,next){
  const k = req.headers['x-admin-key'] || req.body?.key;
  if(!ADMIN_KEY) return res.status(500).json({error:'ADMIN_KEY never set for Render'});
  if(k !== ADMIN_KEY) return res.status(401).json({error:'Wrong admin key'});
  next();
}
app.post('/api/admin/login', (req,res)=>{
  if(!ADMIN_KEY) return res.status(500).json({error:'ADMIN_KEY never set'});
  if(req.body.key === ADMIN_KEY) return res.json({ok:true});
  return res.status(401).json({error:'Wrong password'});
});
app.get('/api/admin/stats', adminAuth, async (req,res)=>{
  const u = await pool.query(`SELECT COUNT(*) c FROM users`);
  const b = await pool.query(`SELECT COALESCE(SUM(balance),0) s FROM wallets`);
  const pw = await pool.query(`SELECT COUNT(*) c FROM transactions WHERE type='withdraw' AND status='pending'`);
  const pb = await pool.query(`SELECT COUNT(*) c FROM bets WHERE status='pending'`);
  res.json({total_users:parseInt(u.rows[0].c), total_balance:parseFloat(b.rows[0].s), pending_withdrawals:parseInt(pw.rows[0].c), pending_bets:parseInt(pb.rows[0].c)});
});
app.get('/api/admin/withdrawals', adminAuth, async (req,res)=>{
  const r = await pool.query(`SELECT t.*, u.name, u.phone FROM transactions t JOIN users u ON u.id=t.user_id WHERE t.type='withdraw' ORDER BY t.id DESC LIMIT 100`);
  res.json(r.rows);
});
app.post('/api/admin/withdrawals/:id/approve', adminAuth, async (req,res)=>{
  await pool.query(`UPDATE transactions SET status='completed' WHERE id=$1`,[req.params.id]);
  res.json({ok:true, message:'Withdrawal approved. User go see Completed for invoice.'});
});
app.post('/api/admin/withdrawals/:id/reject', adminAuth, async (req,res)=>{
  const t = await pool.query(`SELECT * FROM transactions WHERE id=$1`,[req.params.id]);
  if(!t.rows.length) return res.status(404).json({error:'Not found'});
  if(t.rows[0].status !== 'pending') return res.json({ok:false, message:'Already settled'});
  await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[t.rows[0].amount, t.rows[0].user_id]);
  await pool.query(`UPDATE transactions SET status='rejected' WHERE id=$1`,[req.params.id]);
  res.json({ok:true, message:'Rejected. Money don return to user wallet.'});
});
app.get('/api/admin/bets', adminAuth, async (req,res)=>{
  const r = await pool.query(`SELECT b.*, u.name, u.phone FROM bets b JOIN users u ON u.id=b.user_id ORDER BY b.id DESC LIMIT 100`);
  res.json(r.rows);
});
app.post('/api/admin/bets/:id/settle', adminAuth, async (req,res)=>{
  const {status} = req.body;
  if(!['won','lost'].includes(status)) return res.status(400).json({error:'status must be won or lost'});
  const b = await pool.query(`SELECT * FROM bets WHERE id=$1`,[req.params.id]);
  if(!b.rows.length) return res.status(404).json({error:'Bet not found'});
  if(b.rows[0].status !== 'pending') return res.json({ok:false, message:'Already settled'});
  if(status==='won'){
    await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[b.rows[0].potential_win, b.rows[0].user_id]);
  }
  await pool.query(`UPDATE bets SET status=$1 WHERE id=$2`,[status, req.params.id]);
  res.json({ok:true, message:'Bet marked '+status+(status==='won' ? ' - user don receive win.' : '')});
});
app.get('/api/admin/users', adminAuth, async (req,res)=>{
  const r = await pool.query(`SELECT u.id, u.name, u.phone, u.created_at, w.balance, w.bonus FROM users u LEFT JOIN wallets w ON w.user_id=u.id ORDER BY u.id DESC LIMIT 200`);
  res.json(r.rows);
});
app.get('/api/admin/transactions', adminAuth, async (req,res)=>{
  const r = await pool.query(`SELECT t.*, u.name, u.phone FROM transactions t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC LIMIT 100`);
  res.json(r.rows);
});
app.post('/api/admin/add-match', adminAuth, async (req,res)=>{
  const {league, home, away, time, odd1, oddx, odd2} = req.body;
  if(!home||!away) return res.status(400).json({error:'Home + Away needed'});
  const m = await pool.query(`INSERT INTO matches (league,home,away,time,is_live,odd1,oddx,odd2,active) VALUES ($1,$2,$3,$4,false,$5,$6,$7,true) RETURNING *`,[league||'NPFL', home, away, time||'Today', odd1||1.95, oddx||3.10, odd2||3.60]);
  res.json({ok:true, match:m.rows[0]});
});
app.post('/api/admin/bonus', adminAuth, async (req,res)=>{
  const {phone, amount} = req.body;
  const u = await pool.query(`SELECT * FROM users WHERE phone=$1`,[phone]);
  if(!u.rows.length) return res.status(404).json({error:'User not found'});
  await pool.query(`UPDATE wallets SET bonus = bonus + $1 WHERE user_id=$2`,[amount, u.rows[0].id]);
  res.json({ok:true, message:'Bonus '+amount+' added to '+u.rows[0].name});
});

app.get('/', (req,res)=>res.send('KudiBall API is running ⚽'));
const PORT = process.env.PORT || 5000;
app.listen(PORT, ()=>console.log('Server on '+PORT));
