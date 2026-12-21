const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const JWT_SECRET = process.env.JWT_SECRET || 'kudiball-secret-change-this';

// --- ODDSAPI CONFIG ---
const ODDS_API_KEY = process.env.ODDS_API_KEY || 'bd44d00b0ac71755a270bc41ae146d98';
const ODDS_SPORTS = [
  'soccer_epl',
  'soccer_spain_la_liga',
  'soccer_italy_serie_a',
  'soccer_germany_bundesliga',
  'soccer_france_ligue_one',
  'soccer_uefa_champs_league'
];
const LEAGUE_NAMES = {
  'soccer_epl': 'EPL',
  'soccer_spain_la_liga': 'LaLiga',
  'soccer_italy_serie_a': 'Serie A',
  'soccer_germany_bundesliga': 'Bundesliga',
  'soccer_france_ligue_one': 'Ligue 1',
  'soccer_uefa_champs_league': 'UCL'
};

// --- CREATE TABLES ON START ---
async function initDB(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      phone VARCHAR(20) UNIQUE NOT NULL,
      password VARCHAR(200) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS wallets (
      user_id INT PRIMARY KEY REFERENCES users(id),
      balance NUMERIC DEFAULT 0,
      bonus NUMERIC DEFAULT 200,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id),
      type VARCHAR(20),
      amount NUMERIC,
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS bets (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id),
      picks TEXT,
      stake NUMERIC,
      odds NUMERIC,
      potential_win NUMERIC,
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS matches (
      id SERIAL PRIMARY KEY,
      league VARCHAR(50),
      home VARCHAR(100),
      away VARCHAR(100),
      time VARCHAR(100),
      is_live BOOLEAN DEFAULT false,
      home_score INT DEFAULT 0,
      away_score INT DEFAULT 0,
      odd1 NUMERIC, oddx NUMERIC, odd2 NUMERIC,
      active BOOLEAN DEFAULT true
    );
  `);
  // New columns for real OddsAPI matches - safe, no delete your data
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS external_id VARCHAR(100)`);
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS commence_time TIMESTAMP`);
  await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`);

  // Seed matches if empty - only as fallback if OddsAPI never runs
  const c = await pool.query(`SELECT COUNT(*) FROM matches`);
  if(parseInt(c.rows[0].count)===0){
    await pool.query(`INSERT INTO matches (league,home,away,time,is_live,odd1,oddx,odd2) VALUES
      ('EPL','Arsenal','Chelsea','Today 5:30 PM',false,2.10,3.40,3.10),
      ('EPL','Man City','Liverpool','LIVE 67''',true,1.85,3.80,4.20),
      ('LaLiga','Real Madrid','Barcelona','Tomorrow 7:00 PM',false,2.30,3.30,2.90),
      ('NPFL','Enyimba','Kano Pillars','Today 4:00 PM',false,1.95,3.10,3.60)`);
  }
  console.log('DB ready');
}
initDB();

// --- FETCH REAL ODDS FROM ODDSAPI ---
async function fetchRealOdds(){
  if(!ODDS_API_KEY){ console.log('No ODDS_API_KEY'); return {ok:false, error:'No key'}; }
  let total = 0;
  try{
    for(let sport of ODDS_SPORTS){
      let url = `https://api.the-odds-api.com/v4/sports/${sport}/odds/?apiKey=${ODDS_API_KEY}&regions=uk,eu&markets=h2h&oddsFormat=decimal&dateFormat=iso`;
      let res = await fetch(url);
      if(!res.ok){ console.log('OddsAPI error for', sport, res.status); continue; }
      let games = await res.json();
      console.log(sport, 'got', games.length, 'games, remaining:', res.headers.get('x-requests-remaining'), 'used:', res.headers.get('x-requests-used'));

      for(let g of games){
        let book = g.bookmakers && g.bookmakers[0];
        if(!book) continue;
        let market = book.markets.find(m=>m.key==='h2h');
        if(!market) continue;
        let o1 = market.outcomes.find(o=>o.name===g.home_team)?.price;
        let o2 = market.outcomes.find(o=>o.name===g.away_team)?.price;
        let ox = market.outcomes.find(o=>o.name==='Draw')?.price;
        if(!o1||!o2||!ox) continue;

        let league = LEAGUE_NAMES[sport] || sport;
        let kickoff = new Date(g.commence_time);
        let now = new Date();
        let isLive = kickoff <= now && kickoff > new Date(now.getTime() - 2*60*60*1000);
        let timeText = isLive ? 'LIVE' : kickoff.toLocaleString('en-NG',{weekday:'short', day:'numeric', month:'short', hour:'numeric', minute:'2-digit'});

        // Check by external_id first, then by home+away
        let existing = await pool.query(`SELECT id FROM matches WHERE external_id=$1`,[g.id]);
        if(!existing.rows.length){
          existing = await pool.query(`SELECT id FROM matches WHERE home=$1 AND away=$2 AND external_id IS NULL`,[g.home_team, g.away_team]);
        }

        if(existing.rows.length){
          await pool.query(`UPDATE matches SET league=$1, odd1=$2, oddx=$3, odd2=$4, time=$5, is_live=$6, commence_time=$7, external_id=$8, active=true, updated_at=NOW() WHERE id=$9`,
            [league, o1, ox, o2, timeText, isLive, kickoff, g.id, existing.rows[0].id]);
        } else {
          await pool.query(`INSERT INTO matches (league,home,away,time,is_live,odd1,oddx,odd2,active,external_id,commence_time) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10)`,
            [league, g.home_team, g.away_team, timeText, isLive, o1, ox, o2, g.id, kickoff]);
        }
        total++;
      }
    }
    // Hide old fake seed matches that never got a real external_id, once we have real matches
    if(total > 0){
      await pool.query(`UPDATE matches SET active=false WHERE external_id IS NULL AND league != 'NPFL'`);
    }
    console.log('Real odds updated, total:', total);
    return {ok:true, total};
  }catch(e){ console.log('fetchRealOdds error', e.message); return {ok:false, error:e.message}; }
}

// Run once after DB ready, then every 2 hours to save free requests (12/day = ~360/month)
setTimeout(fetchRealOdds, 5000);
setInterval(fetchRealOdds, 2*60*60*1000);

// Manual refresh - for you to test: open https://kudiball.onrender.com/api/admin/refresh-odds
app.get('/api/admin/refresh-odds', async (req,res)=>{
  let r = await fetchRealOdds();
  res.json(r);
});

// --- AUTH MIDDLEWARE ---
function auth(req,res,next){
  const h = req.headers.authorization;
  if(!h) return res.status(401).json({error:'No token'});
  try{ req.user = jwt.verify(h.split(' ')[1], JWT_SECRET); next(); }
  catch(e){ return res.status(401).json({error:'Invalid token'}); }
}

// --- SIGNUP ---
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

// --- LOGIN ---
app.post('/api/login', async (req,res)=>{
  const {phone,password}=req.body;
  const u = await pool.query(`SELECT * FROM users WHERE phone=$1`,[phone]);
  if(!u.rows[0]) return res.status(400).json({error:'User not found'});
  const ok = await bcrypt.compare(password, u.rows[0].password);
  if(!ok) return res.status(400).json({error:'Wrong password'});
  const token = jwt.sign({id:u.rows[0].id, phone}, JWT_SECRET);
  res.json({token, user:{id:u.rows[0].id, name:u.rows[0].name, phone}});
});

// --- ME / WALLET ---
app.get('/api/me', auth, async (req,res)=>{
  const u = await pool.query(`SELECT id,name,phone FROM users WHERE id=$1`,[req.user.id]);
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  res.json({user:u.rows[0], wallet:w.rows[0]});
});

// --- MATCHES ---
app.get('/api/matches', async (req,res)=>{
  const m = await pool.query(`SELECT * FROM matches WHERE active=true ORDER BY commence_time NULLS LAST, id`);
  res.json(m.rows);
});

// --- PLACE BET ---
app.post('/api/bet', auth, async (req,res)=>{
  const {picks, stake, odds} = req.body;
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  if(parseFloat(w.rows[0].balance) < stake) return res.status(400).json({error:'Balance no reach'});
  const potential = stake * odds;
  await pool.query(`UPDATE wallets SET balance = balance - $1 WHERE user_id=$2`,[stake, req.user.id]);
  const b = await pool.query(`INSERT INTO bets (user_id,picks,stake,odds,potential_win) VALUES ($1,$2,$3,$4,$5) RETURNING *`,[req.user.id, picks, stake, odds, potential]);
  res.json(b.rows[0]);
});

// --- MY BETS ---
app.get('/api/bets', auth, async (req,res)=>{
  const b = await pool.query(`SELECT * FROM bets WHERE user_id=$1 ORDER BY id DESC`,[req.user.id]);
  res.json(b.rows);
});

// --- DEPOSIT (Demo - later Paystack webhook go call this) ---
app.post('/api/deposit', auth, async (req,res)=>{
  const {amount} = req.body;
  if(amount < 200) return res.status(400).json({error:'Min deposit ₦200'});
  await pool.query(`UPDATE wallets SET balance = balance + $1 WHERE user_id=$2`,[amount, req.user.id]);
  await pool.query(`INSERT INTO transactions (user_id,type,amount,status) VALUES ($1,'deposit',$2,'completed')`,[req.user.id, amount]);
  res.json({ok:true});
});

// --- WITHDRAW ---
app.post('/api/withdraw', auth, async (req,res)=>{
  const {amount, account, bank} = req.body;
  if(amount < 500) return res.status(400).json({error:'Min withdraw ₦500'});
  const w = await pool.query(`SELECT * FROM wallets WHERE user_id=$1`,[req.user.id]);
  if(parseFloat(w.rows[0].balance) < amount) return res.status(400).json({error:'Balance no reach'});
  await pool.query(`UPDATE wallets SET balance = balance - $1 WHERE user_id=$2`,[amount, req.user.id]);
  await pool.query(`INSERT INTO transactions (user_id,type,amount,status) VALUES ($1,'withdraw',$2,'pending')`,[req.user.id, amount]);
  res.json({ok:true, message:'Withdraw pending, go enter in 2 mins to 1 hour'});
});

app.get('/', (req,res)=>res.send('KudiBall API is running ⚽'));

const PORT = process.env.PORT || 5000;
app.listen(PORT, ()=>console.log('Server on '+PORT));
