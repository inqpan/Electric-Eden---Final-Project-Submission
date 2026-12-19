import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';

const app=express();const port=process.env.PORT||3000;
app.disable('x-powered-by');
if(process.env.NODE_ENV==='production') app.set('trust proxy',1);
// Keep the database and uploads in the same storage folder.
const storageDir=path.resolve(process.env.DATA_DIR||'data');
const uploadDir=path.join(storageDir,'uploads');
if(!process.env.ADMIN_PASSWORD||!process.env.SESSION_SECRET){console.error('Set ADMIN_PASSWORD and SESSION_SECRET in .env');process.exit(1)}
fs.mkdirSync(uploadDir,{recursive:true});
// Open the SQLite database and create any missing tables.
const db=new Database(path.join(storageDir,'site.sqlite'));db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS articles(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,category TEXT NOT NULL,summary TEXT NOT NULL,body TEXT NOT NULL,image TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT,article_id INTEGER NOT NULL,name TEXT NOT NULL,body TEXT NOT NULL,approved INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(article_id) REFERENCES articles(id));`);
db.exec('CREATE TABLE IF NOT EXISTS garden_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, message TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
if(!db.prepare('PRAGMA table_info(articles)').all().some(col=>col.name==='author')) db.exec("ALTER TABLE articles ADD COLUMN author TEXT NOT NULL DEFAULT 'Webmaster'");
// Add starter articles only when the database is empty.
if(!db.prepare('SELECT id FROM articles LIMIT 1').get()){
const add=db.prepare('INSERT INTO articles(title,category,summary,body) VALUES(?,?,?,?)');
add.run('WELCOME TO MY LITTLE CORNER OF THE INTERNET','Personal','A place for things worth thinking about.','The internet used to feel like a neighborhood. You could stumble into someone’s weird little homepage and learn what they loved.\n\nThis is my attempt to bring some of that feeling back. Expect writing about movies, books, music, politics, and whatever else is on my mind.\n\nStay awhile. Leave a comment. Send the link to a friend.');
add.run('WHY MAKE A WEBSITE IN 2026?','Internet','Less algorithm. More curiosity.','I miss the idea of finding things on purpose. Not everything has to be optimized for engagement.\n\nThis place is a work in progress, and that is part of the point.');}
// Persist sessions in the same SQLite database instead of express-session's dev-only MemoryStore.
db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL)');
class SqliteSessionStore extends session.Store {
  get(sid,cb){try{const row=db.prepare('SELECT data FROM sessions WHERE sid=? AND expires_at>?').get(sid,Date.now());cb(null,row?JSON.parse(row.data):null)}catch(err){cb(err)}}
  set(sid,value,cb){try{const expires=value.cookie?.expires?new Date(value.cookie.expires).getTime():Date.now()+12*3600000;db.prepare('INSERT INTO sessions(sid,data,expires_at) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET data=excluded.data,expires_at=excluded.expires_at').run(sid,JSON.stringify(value),expires);cb?.(null)}catch(err){cb?.(err)}}
  destroy(sid,cb){try{db.prepare('DELETE FROM sessions WHERE sid=?').run(sid);cb?.(null)}catch(err){cb?.(err)}}
  touch(sid,value,cb){try{const expires=value.cookie?.expires?new Date(value.cookie.expires).getTime():Date.now()+12*3600000;db.prepare('UPDATE sessions SET expires_at=? WHERE sid=?').run(expires,sid);cb?.(null)}catch(err){cb?.(err)}}
}
// Set security headers and parse incoming form and JSON data.
app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],imgSrc:["'self'",'data:'],fontSrc:["'self'"],objectSrc:["'none'"],baseUri:["'self'"],frameAncestors:["'none'"],frameSrc:['https://open.spotify.com'],formAction:["'self'"]}}}));app.use(express.urlencoded({extended:false,limit:'100kb'}));app.use(express.json({limit:'100kb'}));app.use('/uploads',express.static(uploadDir,{index:false,fallthrough:false,setHeaders(res){res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox")}}));
app.use(session({store:new SqliteSessionStore(),name:'zine.sid',secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:1000*60*60*12}}));
app.get('/health',(req,res)=>res.status(200).send('ok'));
// Escape user content before displaying it as HTML.
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=s=>esc(s).split(/\n\s*\n/).map(p=>`<p>${p.replace(/\n/g,'<br>')}</p>`).join('');
const date=s=>new Date(s+'Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
const categories=['All','Movies','Music','Books','Politics','Personal','Internet','Poetry'];
const cleanup=req=>{if(req.file)try{fs.unlinkSync(req.file.path)}catch{}};
// Increment only on a homepage load. This counts visits, not unique people.
db.exec('CREATE TABLE IF NOT EXISTS site_stats (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0)');
db.prepare("INSERT OR IGNORE INTO site_stats(key,value) VALUES('visits',0)").run();
db.exec("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
// Site-wide theme is chosen only by the webmaster and persisted in SQLite.
const themes={original:'Original Electric Eden',halloween:'Halloween',thanksgiving:'Thanksgiving',christmas:'Christmas',newyear:'New Year’s',winter:'Winter'};
const activeTheme=()=>{const key=db.prepare("SELECT value FROM site_settings WHERE key='active_theme'").get()?.value;return Object.hasOwn(themes,key)?key:'original'};
const themeTaglines={original:'RECLAIMING THE GARDEN',halloween:'HAUNTING THE GARDEN',thanksgiving:'HARVESTING THE GARDEN',christmas:'DECKING THE GARDEN',newyear:'A NEW YEAR IN THE GARDEN',winter:'FREEZING THE GARDEN'};

// Retrieve the featured article and current visitor count.
const featuredId=()=>db.prepare("SELECT value FROM site_settings WHERE key='featured_article_id'").get()?.value;
const featuredArticle=()=>{const id=featuredId();return id?db.prepare('SELECT * FROM articles WHERE id=?').get(id):null};
const visits=()=>db.prepare("SELECT value FROM site_stats WHERE key='visits'").get().value;
const incrementVisits=()=>db.prepare("UPDATE site_stats SET value=value+1 WHERE key='visits'").run();
if(!db.prepare('PRAGMA table_info(garden_entries)').all().some(c=>c.name==='image')) db.exec('ALTER TABLE garden_entries ADD COLUMN image TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS article_submissions(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,author TEXT NOT NULL,category TEXT NOT NULL,summary TEXT NOT NULL,body TEXT NOT NULL,image TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

// Add music fields without changing existing articles or submissions.
for(const table of ['articles','article_submissions']){
  const columns=db.prepare('PRAGMA table_info('+table+')').all();
  if(!columns.some(c=>c.name==='spotify_url'))db.exec('ALTER TABLE '+table+' ADD COLUMN spotify_url TEXT');
  if(!columns.some(c=>c.name==='in_mixtapes'))db.exec('ALTER TABLE '+table+' ADD COLUMN in_mixtapes INTEGER NOT NULL DEFAULT 0');
}

// Mixtapes and tracks are stored separately so track order and article links are preserved.
db.exec(`CREATE TABLE IF NOT EXISTS mixtapes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  curator TEXT NOT NULL,
  description TEXT NOT NULL,
  image TEXT,
  approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS mixtape_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mixtape_id INTEGER NOT NULL REFERENCES mixtapes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  spotify_url TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  article_id INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  UNIQUE(mixtape_id,position)
);`);

// Accept Spotify URLs only, never user-provided iframe HTML.
function spotifyURL(value,kind){
  if(typeof value!=='string'||value.length>500)return null;
  try{
    const url=new URL(value.trim());
    if(url.origin!=='https://open.spotify.com'||url.username||url.password)return null;
    const match=url.pathname.match(/^\/(?:intl-[a-zA-Z-]+\/)?(?:embed\/)?(track|playlist)\/([A-Za-z0-9]{22})\/?$/);
    if(!match||(kind&&match[1]!==kind))return null;
    return 'https://open.spotify.com/'+match[1]+'/'+match[2];
  }catch{return null}
}
function spotifyPlayer(value){
  const url=spotifyURL(value);
  if(!url)return '';
  const height=url.includes('/playlist/')?352:152;
  return `<div class="spotify-player"><iframe src="${esc(url.replace('open.spotify.com/','open.spotify.com/embed/'))}" title="Spotify music player" width="100%" height="${height}" loading="lazy" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">OPEN IN SPOTIFY ↗</a></div>`;
}
function articleMusicFields(a={}){
  return `<label>SPOTIFY SONG OR PLAYLIST LINK (OPTIONAL)<input type="url" name="spotify_url" maxlength="500" value="${esc(a.spotify_url)}" placeholder="https://open.spotify.com/track/..."></label><label class="music-checkbox"><input type="checkbox" name="in_mixtapes" value="1" ${a.in_mixtapes?'checked':''}> INCLUDE AS A SONG REFLECTION IN DIGITAL MIXTAPES</label>`;
}
function articleMusic(body){
  const raw=body.spotify_url;
  if(raw!==undefined&&typeof raw!=='string')return null;
  const url=raw&&raw.trim()?spotifyURL(raw):null;
  if(raw&&raw.trim()&&!url)return null;
  if(body.in_mixtapes==='1'&&!url)return null;
  return {url,listed:url&&body.in_mixtapes==='1'?1:0};
}

// Community gallery: new tables only; existing posts and articles are never reset.
db.exec(`CREATE TABLE IF NOT EXISTS artworks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, artist TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS art_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, artist TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
const artFields=req=>{const title=typeof req.body.title==='string'?req.body.title.trim():'';const artist=typeof req.body.artist==='string'?req.body.artist.trim():'';const description=typeof req.body.description==='string'?req.body.description.trim():'';return title&&title.length<=160&&artist&&artist.length<=80&&description.length<=2000?{title,artist,description}:null};
// Protect forms with a session-specific token.
const csrf=(req)=>{if(!req.session.csrf)req.session.csrf=crypto.randomBytes(24).toString('hex');return req.session.csrf};
const token=req=>`<input type="hidden" name="csrf" value="${csrf(req)}">`;
const check=(req,res,next)=>{if(req.body.csrf!==csrf(req))return res.status(403).send('Invalid form token. Refresh and retry.');next()};
// Restrict webmaster pages to logged-in users.
const admin=(req,res,next)=>req.session.admin?next():res.redirect('/admin/login');
const nav=()=>categories.map(c=>`<a href="/?category=${encodeURIComponent(c)}">${esc(c)}</a>`).join('');
// REST API for published articles.
const apiLoginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 100 });

// Check the webmaster credentials on each API write request.
function apiAdmin(req, res, next) {
  const header = req.get('authorization') || '';
  const match = /^Basic (.+)$/i.exec(header);
  const supplied = Buffer.from(match ? Buffer.from(match[1], 'base64').toString('utf8') : '');
  const expected = Buffer.from('webmaster:' + process.env.ADMIN_PASSWORD);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    res.set('WWW-Authenticate', 'Basic realm="Electric Eden API"');
    return res.status(401).json({ error: 'Webmaster credentials required' });
  }
  next();
}

// Validate the article fields before saving.
function apiArticleFields(req, res, next) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Send application/json' });
  }
  const { title, author, category, summary, body } = req.body || {};
  const valid = typeof title === 'string' && title.trim() && title.length <= 160
    && typeof author === 'string' && author.trim() && author.length <= 80
    && categories.slice(1).includes(category)
    && typeof summary === 'string' && summary.trim() && summary.length <= 500
    && typeof body === 'string' && body.trim() && body.length <= 100000;
  if (!valid) return res.status(400).json({ error: 'Invalid article fields' });
  req.article = [title.trim(), author.trim(), category, summary.trim(), body.trim()];
  next();
}

app.use('/api/articles', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Read all published articles or one article by ID.
app.get('/api/articles', (req, res) => {
  res.json(db.prepare('SELECT * FROM articles ORDER BY id DESC').all());
});

app.get('/api/articles/:id', (req, res) => {
  const article = db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id);
  if (!article) return res.status(404).json({ error: 'Article not found' });
  res.json(article);
});

// Create a new article.
app.post('/api/articles', apiLoginLimit, apiAdmin, apiArticleFields, (req, res) => {
  const result = db.prepare('INSERT INTO articles(title,author,category,summary,body) VALUES(?,?,?,?,?)').run(...req.article);
  const article = db.prepare('SELECT * FROM articles WHERE id=?').get(result.lastInsertRowid);
  res.location('/api/articles/' + article.id).status(201).json(article);
});

// Update an existing article without replacing its cover image.
app.put('/api/articles/:id', apiLoginLimit, apiAdmin, apiArticleFields, (req, res) => {
  const result = db.prepare('UPDATE articles SET title=?,author=?,category=?,summary=?,body=? WHERE id=?').run(...req.article, req.params.id);
  if (!result.changes) return res.status(404).json({ error: 'Article not found' });
  res.json(db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id));
});

// Delete an article and its comments together.
app.delete('/api/articles/:id', apiLoginLimit, apiAdmin, (req, res) => {
  const article = db.prepare('SELECT id FROM articles WHERE id=?').get(req.params.id);
  if (!article) return res.status(404).json({ error: 'Article not found' });
  db.transaction(() => {
    db.prepare('DELETE FROM comments WHERE article_id=?').run(article.id);
    db.prepare('DELETE FROM articles WHERE id=?').run(article.id);
    db.prepare("DELETE FROM site_settings WHERE key='featured_article_id' AND value=?").run(String(article.id));
  })();
  res.sendStatus(204);
});

app.use('/api/articles', (err, req, res, next) => {
  if (err.status === 400 || err.status === 413) {
    return res.status(err.status).json({ error: 'Invalid or oversized request' });
  }
  next(err);
});

// Shared page layout used throughout the site.
function shell(req,title,content){return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} | ELECTRIC EDEN</title><link rel="stylesheet" href="/style.css"></head><body class="theme-${activeTheme()}"><div class="topline">✦ BEST VIEWED WITH AN OPEN MIND ✦ <span>EST. 2026 · INDEPENDENT INTERNET</span></div><div class="site"><header class="masthead"><div class="tiny">WELCOME, WEB SURFER! YOU ARE VISITOR # <b>${String(visits()).padStart(6,'0')}</b></div><h1>ELECTRIC<br><em>EDEN</em><span class="spark">✳</span></h1><div class="sub">${esc(themeTaglines[activeTheme()])} · ART • CULTURE • POLITICS • THE HUMAN CONDITION</div></header><div class="marquee"><div>★ NO ALGORITHMS ★ NO INFINITE SCROLL ★ JUST HUMAN BEINGS WITH THINGS TO SAY ★ YOU HAVE REACHED AN INDEPENDENT CORNER OF THE WEB ★&nbsp;&nbsp;&nbsp;</div></div><div class="layout"><aside class="sidebar"><div class="panel"><div class="panel-title">[ MAIN MENU ]</div><nav><a href="/">⌂ HOME PAGE</a>${nav()}<a class="mission-link" href="/mission">✹ OUR MISSION!</a><a href="/guestbook">✿ THE GARDEN</a><a href="/poetry">✎ POETRY</a><a href="/art">✦ ART GALLERY</a><a href="/mixtapes">♫ DIGITAL MIXTAPES</a><a href="/submit">+ SUBMIT WRITING</a><a href="/about">? ABOUT THIS SITE</a></nav></div><div class="panel smallpanel"><div class="panel-title">[ WEBMASTER'S NOTE ]</div><p>Welcome to my corner of the world wide web. Made by a person, for people.</p><div class="mini-badge">100% HUMAN MADE</div><p class="blink">● UNDER CONSTRUCTION</p></div><div class="panel smallpanel"><div class="panel-title">[ LINKS ]</div><a href="https://neocities.org" target="_blank" rel="noopener">NEOCITIES</a><a href="https://archive.org" target="_blank" rel="noopener">INTERNET ARCHIVE</a></div></aside><main>${content}</main><aside class="rightbar"><div class="panel"><div class="panel-title">[ SITE STATUS ]</div><p><span class="online">●</span> ONLINE & INDEPENDENT</p><p>LAST UPDATE:<br><b>${date(new Date().toISOString().slice(0,19))}</b></p></div><div class="panel"><div class="panel-title">[ THE MANIFESTO ]</div><p>Not everything needs to be content.</p><p>Some things can just exist because somebody cared enough to make them.</p><div class="star">✷</div></div><div class="panel"><div class="panel-title">[ SAY HELLO ]</div><p>Read something interesting? Leave a comment or leave a note in The Garden.</p><a href="/guestbook">VISIT THE GARDEN →</a></div></aside></div><footer>© 2026 ELECTRIC EDEN · HANDMADE ON THE WORLD WIDE WEB · <a href="/admin">WEBMASTER LOGIN</a><div>BEST VIEWED AT ANY RESOLUTION, EVEN ON YOUR WEIRD PHONE.</div></footer></div></body></html>`}
// Build an article preview for the homepage.
function articleCard(a){return `<article class="article-card"><div class="meta">${esc(a.category).toUpperCase()} // BY ${esc(a.author||'Webmaster')} // ${date(a.created_at)}</div>${a.image?`<img class="cover" src="${esc(a.image)}" alt="Article cover">`:''}<h2><a href="/article/${a.id}">${esc(a.title)}</a></h2><p>${esc(a.summary)}</p><a class="read" href="/article/${a.id}">READ ARTICLE →</a></article>`}
app.get('/style.css',(req,res)=>res.sendFile(path.resolve('style.css')));
app.get('/',(req,res)=>{incrementVisits();let cat=categories.includes(req.query.category)?req.query.category:'All';let articles=cat==='All'?db.prepare('SELECT * FROM articles ORDER BY id DESC').all():db.prepare('SELECT * FROM articles WHERE category=? ORDER BY id DESC').all(cat);res.send(shell(req,'Home',`${cat==='All'&&featuredArticle()?`<section class="featured-piece"><div class="featured-label">✦ WEBMASTER'S PICK · FEATURED PIECE ✦</div>${articleCard(featuredArticle())}</section>`:''}<div class="welcome"><div class="eyebrow">✳ INDEPENDENT THOUGHT SINCE 2026 ✳</div><h2>WELCOME TO THE<br><i>OTHER</i> INTERNET.</h2><p>A little space for big thoughts. Movies, music, books, politics, and the beautiful mess of being alive. No feeds deciding what you see. Just click around.</p><div class="welcome-bottom">↳ START EXPLORING BELOW <span>✦ ✦ ✦</span></div></div><div class="mission-teaser"><div class="mission-stamp">✹ THE WEB BELONGS TO EVERYONE ✹</div><h2>RECLAIM YOUR CORNER OF THE INTERNET!</h2><p>Less algorithm. More community. More weird little websites made by actual people. <strong>We believe in a grassroots, decentralized, human-sized web.</strong></p><a class="read" href="/mission">READ OUR MISSION ↗</a></div><div class="section-heading"><h2>✳ ${cat==='All'?'LATEST TRANSMISSIONS':esc(cat).toUpperCase()}</h2><span>${articles.length} ENTRIES FOUND</span></div><div class="articles">${articles.map(articleCard).join('')||'<p>No entries here yet. Check back soon!</p>'}</div>`))});
// Show published poems and individual articles.
app.get('/poetry',(req,res)=>{const poems=db.prepare("SELECT * FROM articles WHERE category='Poetry' ORDER BY id DESC").all();res.send(shell(req,'Poetry',`<div class="garden-intro"><div class="garden-stamp">✿ WORDS FROM OUR COMMUNITY ✿</div><h2>POETRY</h2><p>Verses, fragments, and feelings. Share something you've written.</p><a class="read" href="/submit?type=poetry">SUBMIT A POEM →</a></div><div class="articles">${poems.map(articleCard).join('')||'<p>No poems yet. Be the first to submit one!</p>'}</div>`))});
app.get('/article/:id',(req,res)=>{let a=db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id);if(!a)return res.status(404).send(shell(req,'Not found','<h2>404 — Article not found</h2>'));let comments=db.prepare('SELECT * FROM comments WHERE article_id=? AND approved=1 ORDER BY id DESC').all(a.id);res.send(shell(req,a.title,`<div class="article-full"><a href="/">← BACK TO HOME</a><div class="meta">${esc(a.category).toUpperCase()} // BY ${esc(a.author||'Webmaster')} // ${date(a.created_at)}</div><h2>${esc(a.title)}</h2><p class="summary">${esc(a.summary)}</p>${a.image?`<img class="cover" src="${esc(a.image)}" alt="Article cover">`:''}${spotifyPlayer(a.spotify_url)}<div class="prose">${fmt(a.body)}</div></div><div class="comments"><div class="section-heading"><h2>✎ COMMENTS (${comments.length})</h2></div>${comments.map(c=>`<div class="comment"><b>${esc(c.name)}</b> <small>${date(c.created_at)}</small><p>${fmt(c.body)}</p></div>`).join('')||'<p>Be the first to leave a comment!</p>'}<h3>LEAVE A COMMENT</h3><p class="hint">Comments appear after approval. No account needed.</p><form method="post" action="/article/${a.id}/comment">${token(req)}<label>YOUR NAME<input name="name" maxlength="60" required></label><label>YOUR MESSAGE<textarea name="body" maxlength="2000" required rows="5"></textarea></label><button>POST COMMENT →</button></form></div>`))});
// Limit repeated comments to reduce spam.
const commentLimit=rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:'draft-7',legacyHeaders:false});
app.post('/article/:id/comment',commentLimit,check,(req,res)=>{let a=db.prepare('SELECT id FROM articles WHERE id=?').get(req.params.id);if(!a)return res.sendStatus(404);let name=(req.body.name||'').trim(),body=(req.body.body||'').trim();if(!name||!body||name.length>60||body.length>2000)return res.status(400).send('Invalid comment');db.prepare('INSERT INTO comments(article_id,name,body) VALUES(?,?,?)').run(a.id,name,body);res.send(shell(req,'Comment received','<div class="welcome"><h2>THANK YOU!</h2><p>Your comment is waiting for approval.</p><a href="/">← HOME</a></div>'))});
app.get('/mission',(req,res)=>res.send(shell(req,'Our Mission',`<article class="mission-page"><div class="mission-stamp">★ OUR INTERNET MANIFESTO ★</div><h2>THE INTERNET SHOULD BELONG TO <em>US.</em></h2><p class="mission-lead">We miss the internet that felt like a neighborhood instead of a shopping mall.</p><p>There was a time when you could follow a strange hyperlink and land on someone's handmade homepage. People built websites because they had something to say, something to share, or simply because making a little place of their own was fun.</p><p>We want to bring back that spirit: <strong>a grassroots, decentralized internet where people—not algorithms—decide what matters.</strong></p><div class="mission-principles"><section><b>01 // PEOPLE BEFORE PLATFORMS</b><p>Ideas should travel through friends, links, communities, and curiosity—not just whatever a feed decides to promote.</p></section><section><b>02 // MAKE THINGS, DON'T JUST CONSUME</b><p>Write your own thoughts. Share your art. Build a page. Recommend a book. The internet should invite participation, not endless scrolling.</p></section><section><b>03 // SMALL SITES, BIG IDEAS</b><p>Independent websites give people room to experiment, disagree, and be themselves without chasing engagement metrics.</p></section><section><b>04 // KEEP THE WEB OPEN</b><p>Support open standards, accessible pages, hyperlinks, and the ability to move your work between hosts. No single company should own the conversation.</p></section></div><h3>THIS SITE IS A SMALL START.</h3><p>Here you'll find writing about film, music, books, politics, and whatever else deserves a conversation. Read an article, leave a thoughtful comment, share a link, and make a website of your own.</p><p>We're not pretending the old internet was perfect. We just believe its best qualities—creativity, independence, and community—are worth fighting for.</p><div class="mission-footer">✳ NO FEED REQUIRED. JUST FOLLOW THE LINKS. ✳<p><a class="read" href="/">← EXPLORE THE ARTICLES</a></p></div></article>`)));
app.get('/about',(req,res)=>res.send(shell(req,'About','<div class="welcome"><h2>ABOUT THIS SITE</h2><p>A personal webzine about books, films, music, politics, and the things worth talking about. An alternative to algorithm-first publishing.</p><p>Made with HTML, CSS, a little JavaScript, and a lot of love for the old web.</p></div>')));
// Accept image uploads up to 5 MB.
const upload=multer({storage:multer.diskStorage({destination:uploadDir,filename:(req,file,cb)=>cb(null,crypto.randomUUID()+path.extname(file.originalname).toLowerCase())}),limits:{fileSize:5*1024*1024},fileFilter:(req,file,cb)=>cb(null,['image/jpeg','image/png','image/gif','image/webp'].includes(file.mimetype))});
// Display approved Garden notes and accept new submissions.
app.get('/guestbook',(req,res)=>{const entries=db.prepare('SELECT * FROM garden_entries WHERE approved=1 ORDER BY id DESC LIMIT 100').all();res.send(shell(req,'The Garden',`<section class="garden-intro"><div class="garden-stamp">✿ ELECTRIC EDEN COMMUNITY ✿</div><h2>THE GARDEN</h2><p>Welcome to our little patch of the World Wide Web. Leave a note, introduce yourself, share a thought, or just say hello. Every message is another little thing growing here.</p><div class="garden-motto">✿ PLANT A THOUGHT · LEAVE A TRACE · STAY AWHILE ✿</div></section><section class="garden-form"><h3>✎ LEAVE SOMETHING IN THE GARDEN</h3><p class="hint">No account required. Messages appear after the webmaster approves them.</p><form action="/guestbook" method="post" enctype="multipart/form-data">${token(req)}<label>YOUR NAME OR NICKNAME<input name="name" maxlength="60" required autocomplete="nickname"></label><label>YOUR MESSAGE<textarea name="message" maxlength="1200" rows="5" required placeholder="What's on your mind?"></textarea></label><label>OPTIONAL PICTURE (ONE IMAGE, MAX 5MB)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp"></label><div class="garden-trap" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div><button type="submit">✿ PLANT YOUR MESSAGE →</button></form></section><section class="garden-wall"><div class="section-heading"><h2>✿ NOTES FROM THE GARDEN</h2><span>${entries.length} RECENT NOTES</span></div>${entries.length?entries.map((e,i)=>`<article class="garden-note"><div class="garden-note-head"><b>✿ ${esc(e.name)}</b><small>${date(e.created_at)}</small></div><div class="garden-note-body">${fmt(e.message)}${e.image?`<p><img class="garden-picture" src="${esc(e.image)}" alt="Photo attached to Garden entry" loading="lazy"></p>`:''}</div></article>`).join(''):'<div class="garden-empty">The garden is quiet for now. Be the first to leave a note! ✿</div>'}</section>`))});
app.post('/guestbook',commentLimit,upload.single('image'),validateUpload,(req,res,next)=>{if(req.body.csrf!==csrf(req)){cleanup(req);return res.sendStatus(403)}next()},(req,res)=>{if(req.body.website){cleanup(req);return res.redirect(303,'/guestbook/thanks')};const name=String(req.body.name||'').trim(),message=String(req.body.message||'').trim();if(!name||!message||name.length>60||message.length>1200){cleanup(req);return res.status(400).send(shell(req,'Invalid entry','<div class="welcome"><h2>CHECK YOUR MESSAGE</h2><p>Please include a name (up to 60 characters) and a message (up to 1200 characters).</p><a href="/guestbook">← BACK TO THE GARDEN</a></div>'))};db.prepare('INSERT INTO garden_entries(name,message,image) VALUES(?,?,?)').run(name,message,req.file?'/uploads/'+req.file.filename:null);res.redirect(303,'/guestbook/thanks')});
app.get('/guestbook/thanks',(req,res)=>res.send(shell(req,'Thank you','<div class="garden-intro"><h2>✿ THANK YOU!</h2><p>Your note has been planted! It will appear in The Garden once the webmaster approves it.</p><a class="read" href="/guestbook">← BACK TO THE GARDEN</a></div>')));

// Build the public article and poetry submission form.
function submissionEditor(req,poetry=false,a={}){return shell(req,'Submit Writing',`<div class="admin"><h2>${poetry?'SUBMIT A POEM':'SUBMIT AN ARTICLE'}</h2><p class="hint">Your writing will appear only after approval.</p><form method="post" action="/submit" enctype="multipart/form-data">${token(req)}<label>TITLE<input name="title" maxlength="160" value="${esc(a.title)}" required></label><label>AUTHOR NAME<input name="author" maxlength="80" value="${esc(a.author)}" required></label><label>CATEGORY<select name="category">${categories.slice(1).map(c=>`<option ${((a.category|| (poetry?'Poetry':'Personal'))===c)?'selected':''}>${c}</option>`).join('')}</select></label><label>SHORT DESCRIPTION<textarea name="summary" rows="3" maxlength="500" required>${esc(a.summary)}</textarea></label><label>ARTICLE TEXT (BLANK LINES MAKE PARAGRAPHS)<textarea name="body" rows="18" maxlength="100000" required>${esc(a.body)}</textarea></label>${articleMusicFields(a)}<label>OPTIONAL COVER IMAGE (JPG, PNG, GIF, WEBP; MAX 5MB)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp"></label><div class="garden-trap" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div><button>SUBMIT FOR APPROVAL →</button></form></div>`)}
app.get('/submit',(req,res)=>res.send(submissionEditor(req,req.query.type==='poetry')));
const submissionLimit=rateLimit({windowMs:60*60*1000,limit:5,standardHeaders:'draft-7',legacyHeaders:false});
app.post('/submit',submissionLimit,upload.single('image'),validateUpload,(req,res,next)=>{if(req.body.csrf!==csrf(req)){cleanup(req);return res.sendStatus(403)}next()},(req,res)=>{if(req.body.website){cleanup(req);return res.redirect(303,'/submit/thanks')}const music=articleMusic(req.body);if(!music){cleanup(req);return res.status(400).send('Use a valid Spotify song or playlist link to include this reflection.');}const {title,author,category,summary,body}=req.body;const valid=typeof title==='string'&&title.trim()&&title.length<=160&&typeof author==='string'&&author.trim()&&author.length<=80&&categories.slice(1).includes(category)&&typeof summary==='string'&&summary.trim()&&summary.length<=500&&typeof body==='string'&&body.trim()&&body.length<=100000;if(!valid){cleanup(req);return res.status(400).send('Invalid submission. Check all required fields.')}db.prepare('INSERT INTO article_submissions(title,author,category,summary,body,image,spotify_url,in_mixtapes) VALUES(?,?,?,?,?,?,?,?)').run(title.trim(),author.trim(),category,summary.trim(),body.trim(),req.file?'/uploads/'+req.file.filename:null,music.url,music.listed);res.redirect(303,'/submit/thanks')});
app.get('/submit/thanks',(req,res)=>res.send(shell(req,'Submission received','<div class="welcome"><h2>THANK YOU FOR WRITING!</h2><p>Your submission is awaiting webmaster approval.</p><a href="/">← HOME</a></div>')));

// A standalone gallery: image uploads are moderated before publication.
app.get('/art',(req,res)=>{const works=db.prepare('SELECT * FROM artworks ORDER BY id DESC').all();res.send(shell(req,'The Gallery',`<section class="garden-intro"><div class="garden-stamp">✦ COMMUNITY ART ✦</div><h2>THE GALLERY</h2><p>A little space for the art people make. Paintings, drawings, photography, digital art, and everything in between.</p><a class="read" href="/art/submit">✎ SUBMIT YOUR ART →</a></section><div class="section-heading"><h2>✦ THE GALLERY</h2><span>${works.length} WORKS</span></div><div class="art-grid">${works.map(w=>`<article class="art-card"><a href="/art/${w.id}"><img src="${esc(w.image)}" alt="${esc(w.title)}" loading="lazy"></a><h3><a href="/art/${w.id}">${esc(w.title)}</a></h3><p>BY ${esc(w.artist)}</p></article>`).join('')||'<p>No artwork yet. Be the first to share something!</p>'}</div>`))});
app.get('/art/submit',(req,res)=>res.send(shell(req,'Submit Art',`<div class="admin"><h2>✎ SUBMIT YOUR ART</h2><p class="hint">One image per submission. Your artwork will appear only after the webmaster approves it. No account needed.</p><form method="post" action="/art/submit" enctype="multipart/form-data">${token(req)}<label>ARTWORK TITLE<input name="title" maxlength="160" required></label><label>ARTIST NAME OR PEN NAME<input name="artist" maxlength="80" required></label><label>DESCRIPTION (OPTIONAL)<textarea name="description" maxlength="2000" rows="5"></textarea></label><label>ARTWORK IMAGE (JPG, PNG, GIF, WEBP; MAX 5MB)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp" required></label><div class="garden-trap" aria-hidden="true"><label>Leave empty<input name="website" tabindex="-1" autocomplete="off"></label></div><button>SUBMIT FOR APPROVAL →</button></form></div>`)));
app.post('/art/submit',submissionLimit,upload.single('image'),validateUpload,(req,res,next)=>{if(req.body.csrf!==csrf(req)){cleanup(req);return res.sendStatus(403)}next()},(req,res)=>{if(req.body.website){cleanup(req);return res.redirect(303,'/art/thanks')}const fields=artFields(req);if(!fields||!req.file){cleanup(req);return res.status(400).send('Artwork title, artist and a valid image are required.')}db.prepare('INSERT INTO art_submissions(title,artist,description,image) VALUES(?,?,?,?)').run(fields.title,fields.artist,fields.description,'/uploads/'+req.file.filename);res.redirect(303,'/art/thanks')});
app.get('/art/thanks',(req,res)=>res.send(shell(req,'Art Received','<div class="welcome"><h2>THANK YOU FOR SHARING!</h2><p>Your artwork is waiting for webmaster approval.</p><a href="/art">← BACK TO THE GALLERY</a></div>')));
app.get('/art/:id',(req,res)=>{const w=db.prepare('SELECT * FROM artworks WHERE id=?').get(req.params.id);if(!w)return res.sendStatus(404);res.send(shell(req,w.title,`<article class="art-detail"><a href="/art">← BACK TO THE GALLERY</a><h2>${esc(w.title)}</h2><p>BY ${esc(w.artist)} · ${date(w.created_at)}</p><a href="${esc(w.image)}" target="_blank" rel="noopener"><img src="${esc(w.image)}" alt="${esc(w.title)}"></a><div>${fmt(w.description)}</div></article>`))});

// Limit login attempts and verify the webmaster password.
const loginLimit=rateLimit({windowMs:15*60*1000,limit:10});
app.get('/admin/login',(req,res)=>res.send(shell(req,'Webmaster Login',`<div class="admin"><h2>WEBMASTER LOGIN</h2><form method="post" action="/admin/login">${token(req)}<label>ADMIN PASSWORD<input type="password" name="password" required></label><button>ENTER →</button></form></div>`)));
app.post('/admin/login',loginLimit,check,(req,res)=>{const supplied=Buffer.from(String(req.body.password||''));const expected=Buffer.from(process.env.ADMIN_PASSWORD);if(supplied.length!==expected.length||!crypto.timingSafeEqual(supplied,expected))return res.status(401).send(shell(req,'Login failed','<div class="admin"><h2>WRONG PASSWORD</h2><a href="/admin/login">TRY AGAIN</a></div>'));req.session.regenerate(err=>{if(err)return res.sendStatus(500);req.session.admin=true;req.session.save(err=>err?res.sendStatus(500):res.redirect('/admin'))})});
// Display the webmaster dashboard and pending submissions.
app.get('/admin',admin,(req,res)=>{let articles=db.prepare('SELECT * FROM articles ORDER BY id DESC').all(),pending=db.prepare('SELECT c.*,a.title FROM comments c JOIN articles a ON a.id=c.article_id WHERE c.approved=0 ORDER BY c.id DESC').all(),gardenPending=db.prepare('SELECT * FROM garden_entries WHERE approved=0 ORDER BY id DESC').all(),submissions=db.prepare('SELECT * FROM article_submissions ORDER BY id DESC').all();res.send(shell(req,'Dashboard',`<div class="admin"><h2>✳ WEBMASTER CONTROL PANEL</h2><section class="theme-manager"><h3>✳ SITE-WIDE SEASONAL THEME</h3><p>Choose the look of Electric Eden. This changes the whole site immediately and keeps all writing, artwork and features intact.</p><form method="post" action="/admin/theme">${token(req)}<label>ACTIVE THEME<select name="theme">${Object.entries(themes).map(([key,name])=>`<option value="${key}" ${activeTheme()===key?'selected':''}>${esc(name)}</option>`).join('')}</select></label><button type="submit">APPLY SITE THEME →</button></form><p class="hint">Currently active: <b>${esc(themes[activeTheme()])}</b></p></section><section class="featured-manager"><h3>✦ HOMEPAGE FEATURED PIECE</h3><p>Choose the published article or poem visitors see highlighted on the homepage. Select none to remove the feature.</p><form method="post" action="/admin/featured">${token(req)}<label>FEATURED WRITING<select name="article_id"><option value="">NONE — NO FEATURED PIECE</option>${articles.map(a=>`<option value="${a.id}" ${String(a.id)===featuredId()?'selected':''}>${esc(a.title)} — ${esc(a.author||'Webmaster')}</option>`).join('')}</select></label><button type="submit">SAVE FEATURED PIECE →</button></form></section><p><a class="read" href="/admin/new">+ WRITE A NEW ARTICLE</a></p><form action="/admin/logout" method="post">${token(req)}<button>LOG OUT</button></form>${mixtapeAdminSection()}<h3>THE GALLERY — ART AWAITING APPROVAL</h3>${db.prepare('SELECT * FROM art_submissions ORDER BY id DESC').all().map(w=>`<div class="comment"><b>${esc(w.title)}</b> BY ${esc(w.artist)}<p>${esc(w.description)}</p><img class="art-review-image" src="${esc(w.image)}" alt="Submitted artwork"><div><form method="post" action="/admin/art/${w.id}/approve">${token(req)}<button>APPROVE</button></form> <form method="post" action="/admin/art/${w.id}/reject">${token(req)}<button>REJECT</button></form></div></div>`).join('')||'<p>No artwork awaiting approval.</p>'}<h3>PUBLISHED ARTWORK</h3>${db.prepare('SELECT * FROM artworks ORDER BY id DESC').all().map(w=>`<div class="admin-row"><b>${esc(w.title)}</b> BY ${esc(w.artist)} <a href="/art/${w.id}">VIEW</a><form method="post" action="/admin/art/${w.id}/delete">${token(req)}<button>DELETE</button></form></div>`).join('')||'<p>No published art yet.</p>'}<h3>YOUR ARTICLES</h3>${articles.map(a=>`<div class="admin-row"><b>${esc(a.title)}</b> <a href="/admin/edit/${a.id}">EDIT</a> <form method="post" action="/admin/delete/${a.id}">${token(req)}<button>DELETE</button></form></div>`).join('')}<h3>ARTICLES & POETRY AWAITING APPROVAL (${submissions.length})</h3>${submissions.map(a=>`<div class="comment"><b>${esc(a.title)}</b> // ${esc(a.category)} // BY ${esc(a.author)} <small>${date(a.created_at)}</small><p>${esc(a.summary)}</p><a href="/admin/submissions/${a.id}">REVIEW / EDIT →</a></div>`).join('')||'<p>No writing awaiting approval.</p>'}<h3>COMMENTS WAITING FOR APPROVAL (${pending.length})</h3>${pending.map(c=>`<div class="comment"><b>${esc(c.name)}</b> on ${esc(c.title)}<p>${fmt(c.body)}</p><form method="post" action="/admin/comments/${c.id}/approve">${token(req)}<button>APPROVE</button></form> <form method="post" action="/admin/comments/${c.id}/delete">${token(req)}<button>DELETE</button></form></div>`).join('')||'<p>No comments awaiting approval.</p>'}<h3>THE GARDEN — NOTES WAITING FOR APPROVAL (${gardenPending.length})</h3>${gardenPending.map(e=>`<div class="comment"><b>${esc(e.name)}</b> <small>${date(e.created_at)}</small><div>${fmt(e.message)}${e.image?`<p><img class="garden-picture" src="${esc(e.image)}" alt="Garden attachment"></p>`:''}</div><form method="post" action="/admin/garden/${e.id}/approve">${token(req)}<button>APPROVE</button></form> <form method="post" action="/admin/garden/${e.id}/delete">${token(req)}<button>DELETE</button></form></div>`).join('')||'<p>No garden notes awaiting approval.</p>'}<h3>MANAGE PUBLISHED GARDEN NOTES</h3><p><a href="/admin/garden">VIEW / DELETE PUBLISHED NOTES →</a></p></div>`))});
// Check that the uploaded file matches its image format.
function validateUpload(req,res,next){
  if(!req.file)return next();
  try{
    const b=fs.readFileSync(req.file.path);
    const ext=path.extname(req.file.filename).toLowerCase();
    const jpg=b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff;
    const png=b.length>=8&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    const gif=b.length>=6&&['GIF87a','GIF89a'].includes(b.toString('ascii',0,6));
    const webp=b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
    const valid=({'.jpg':jpg,'.jpeg':jpg,'.png':png,'.gif':gif,'.webp':webp})[ext]===true;
    if(!valid){fs.unlinkSync(req.file.path);return res.status(400).send('Invalid image file. Upload a genuine JPG, PNG, GIF or WEBP.');}
    next();
  }catch(e){try{fs.unlinkSync(req.file.path)}catch{}next(e)}
}
// Reuse the same form to create and edit articles.
function editor(req,a={}){return shell(req,'Article Editor',`<div class="admin"><h2>${a.id?'EDIT':'NEW'} ARTICLE</h2><form method="post" action="${a.id?'/admin/edit/'+a.id:'/admin/new'}" enctype="multipart/form-data">${token(req)}<label>TITLE<input name="title" value="${esc(a.title)}" maxlength="160" required></label><label>AUTHOR NAME<input name="author" value="${esc(a.author||'Webmaster')}" maxlength="80" required></label><label>CATEGORY<select name="category">${categories.slice(1).map(c=>`<option ${a.category===c?'selected':''}>${c}</option>`).join('')}</select></label><label>SHORT DESCRIPTION<textarea name="summary" rows="3" maxlength="500" required>${esc(a.summary)}</textarea></label><label>ARTICLE TEXT (BLANK LINES MAKE PARAGRAPHS)<textarea name="body" rows="18" required>${esc(a.body)}</textarea></label>${articleMusicFields(a)}<label>OPTIONAL COVER IMAGE (JPG, PNG, GIF, WEBP; MAX 5MB)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp"></label>${a.image?`<p>Current image: <img src="${esc(a.image)}" width="180" alt="Current cover"></p>`:''}<button>${a.id?'SAVE CHANGES':'PUBLISH ARTICLE'} →</button></form><p><a href="/admin">← BACK TO DASHBOARD</a></p></div>`)}
app.get('/admin/submissions/:id',admin,(req,res)=>{const a=db.prepare('SELECT * FROM article_submissions WHERE id=?').get(req.params.id);if(!a)return res.sendStatus(404);res.send(shell(req,'Review Submission',`<div class="admin"><h2>REVIEW COMMUNITY SUBMISSION</h2><p>Editing and approving publishes the article. Rejecting removes the submission.</p><form method="post" action="/admin/submissions/${a.id}/approve" enctype="multipart/form-data">${token(req)}<label>TITLE<input name="title" maxlength="160" value="${esc(a.title)}" required></label><label>AUTHOR NAME<input name="author" maxlength="80" value="${esc(a.author)}" required></label><label>CATEGORY<select name="category">${categories.slice(1).map(c=>`<option ${a.category===c?'selected':''}>${c}</option>`).join('')}</select></label><label>SHORT DESCRIPTION<textarea name="summary" maxlength="500" rows="3" required>${esc(a.summary)}</textarea></label><label>ARTICLE TEXT<textarea name="body" maxlength="100000" rows="18" required>${esc(a.body)}</textarea></label>${a.image?`<p>Submitted cover: <img class="cover" src="${esc(a.image)}" alt="Submitted cover"></p>`:''}${articleMusicFields(a)}<label>REPLACE COVER (OPTIONAL)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp"></label><button>APPROVE & PUBLISH →</button></form><form method="post" action="/admin/submissions/${a.id}/reject">${token(req)}<button>REJECT SUBMISSION</button></form><p><a href="/admin">← BACK TO DASHBOARD</a></p></div>`))});
// Publish approved writing and remove it from the queue.
app.post('/admin/submissions/:id/approve',admin,upload.single('image'),validateUpload,(req,res,next)=>{if(req.body.csrf!==csrf(req)){cleanup(req);return res.sendStatus(403)}next()},(req,res)=>{const a=db.prepare('SELECT * FROM article_submissions WHERE id=?').get(req.params.id);if(!a){cleanup(req);return res.sendStatus(404)}const music=articleMusic(req.body);if(!music){cleanup(req);return res.status(400).send('Use a valid Spotify song or playlist link to include this reflection.');}const {title,author,category,summary,body}=req.body;const valid=typeof title==='string'&&title.trim()&&title.length<=160&&typeof author==='string'&&author.trim()&&author.length<=80&&categories.slice(1).includes(category)&&typeof summary==='string'&&summary.trim()&&summary.length<=500&&typeof body==='string'&&body.trim()&&body.length<=100000;if(!valid){cleanup(req);return res.status(400).send('Invalid article')}const publish=db.transaction(()=>{db.prepare('INSERT INTO articles(title,author,category,summary,body,image,spotify_url,in_mixtapes) VALUES(?,?,?,?,?,?,?,?)').run(title.trim(),author.trim(),category,summary.trim(),body.trim(),req.file?'/uploads/'+req.file.filename:a.image,music.url,music.listed);db.prepare('DELETE FROM article_submissions WHERE id=?').run(a.id)});publish();if(req.file&&a.image)try{fs.unlinkSync(path.join(uploadDir,path.basename(a.image)))}catch{}res.redirect(303,'/admin')});
app.post('/admin/submissions/:id/reject',admin,check,(req,res)=>{const a=db.prepare('SELECT * FROM article_submissions WHERE id=?').get(req.params.id);if(a){db.prepare('DELETE FROM article_submissions WHERE id=?').run(a.id);if(a.image)try{fs.unlinkSync(path.join(uploadDir,path.basename(a.image)))}catch{}}res.redirect(303,'/admin')});
// Move approved artwork into the public gallery.
app.post('/admin/art/:id/approve',admin,check,(req,res)=>{const w=db.prepare('SELECT * FROM art_submissions WHERE id=?').get(req.params.id);if(!w)return res.sendStatus(404);db.transaction(()=>{db.prepare('INSERT INTO artworks(title,artist,description,image) VALUES(?,?,?,?)').run(w.title,w.artist,w.description,w.image);db.prepare('DELETE FROM art_submissions WHERE id=?').run(w.id)})();res.redirect(303,'/admin')});
app.post('/admin/art/:id/reject',admin,check,(req,res)=>{const w=db.prepare('SELECT * FROM art_submissions WHERE id=?').get(req.params.id);if(w){db.prepare('DELETE FROM art_submissions WHERE id=?').run(w.id);try{fs.unlinkSync(path.join(uploadDir,path.basename(w.image)))}catch{}}res.redirect(303,'/admin')});
app.post('/admin/art/:id/delete',admin,check,(req,res)=>{const w=db.prepare('SELECT * FROM artworks WHERE id=?').get(req.params.id);if(w){db.prepare('DELETE FROM artworks WHERE id=?').run(w.id);try{fs.unlinkSync(path.join(uploadDir,path.basename(w.image)))}catch{}}res.redirect(303,'/admin')});
// Save the theme or featured article selected by the webmaster.
app.post('/admin/theme',admin,check,(req,res)=>{const theme=req.body.theme;if(typeof theme!=='string'||!Object.hasOwn(themes,theme))return res.sendStatus(400);db.prepare("INSERT INTO site_settings(key,value) VALUES('active_theme',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(theme);res.redirect(303,'/admin')});
app.post('/admin/featured',admin,check,(req,res)=>{const id=String(req.body.article_id||'');if(id&&!/^\d+$/.test(id))return res.sendStatus(400);if(id&&!db.prepare('SELECT id FROM articles WHERE id=?').get(id))return res.sendStatus(400);if(id)db.prepare("INSERT INTO site_settings(key,value) VALUES('featured_article_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(id);else db.prepare("DELETE FROM site_settings WHERE key='featured_article_id'").run();res.redirect(303,'/admin')});
// Create, edit, and delete published articles.
app.get('/admin/new',admin,(req,res)=>res.send(editor(req)));
app.post('/admin/new',admin,upload.single('image'),validateUpload,check,(req,res)=>{const music=articleMusic(req.body);if(!music){cleanup(req);return res.status(400).send('Use a valid Spotify song or playlist link to include this reflection.');}let {title,author,category,summary,body}=req.body;if(!title||!author||!author.trim()||author.length>80||!summary||!body||!categories.slice(1).includes(category)||title.length>160||summary.length>500||body.length>100000)return res.status(400).send('Invalid article');db.prepare('INSERT INTO articles(title,author,category,summary,body,image,spotify_url,in_mixtapes) VALUES(?,?,?,?,?,?,?,?)').run(title.trim(),author.trim(),category,summary.trim(),body.trim(),req.file?'/uploads/'+req.file.filename:null,music.url,music.listed);res.redirect('/admin')});
app.get('/admin/edit/:id',admin,(req,res)=>{let a=db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id);if(!a)return res.sendStatus(404);res.send(editor(req,a))});
app.post('/admin/edit/:id',admin,upload.single('image'),validateUpload,check,(req,res)=>{let a=db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id);if(!a)return res.sendStatus(404);const music=articleMusic(req.body);if(!music){cleanup(req);return res.status(400).send('Use a valid Spotify song or playlist link to include this reflection.');}let {title,author,category,summary,body}=req.body;if(!title||!author||!author.trim()||author.length>80||!summary||!body||!categories.slice(1).includes(category)||title.length>160||summary.length>500||body.length>100000)return res.status(400).send('Invalid article');db.prepare('UPDATE articles SET title=?,author=?,category=?,summary=?,body=?,image=?,spotify_url=?,in_mixtapes=? WHERE id=?').run(title.trim(),author.trim(),category,summary.trim(),body.trim(),req.file?'/uploads/'+req.file.filename:a.image,music.url,music.listed,a.id);res.redirect('/admin')});
app.post('/admin/delete/:id',admin,check,(req,res)=>{db.prepare('DELETE FROM comments WHERE article_id=?').run(req.params.id);db.prepare('DELETE FROM articles WHERE id=?').run(req.params.id);res.redirect('/admin')});
// Moderate comments and Garden notes.
app.post('/admin/comments/:id/approve',admin,check,(req,res)=>{db.prepare('UPDATE comments SET approved=1 WHERE id=?').run(req.params.id);res.redirect('/admin')});
app.post('/admin/comments/:id/delete',admin,check,(req,res)=>{db.prepare('DELETE FROM comments WHERE id=?').run(req.params.id);res.redirect('/admin')});
app.get('/admin/garden',admin,(req,res)=>{const entries=db.prepare('SELECT * FROM garden_entries WHERE approved=1 ORDER BY id DESC LIMIT 200').all();res.send(shell(req,'Manage The Garden',`<div class="admin"><h2>✿ MANAGE THE GARDEN</h2><a href="/admin">← BACK TO DASHBOARD</a>${entries.map(e=>`<div class="comment"><b>${esc(e.name)}</b> <small>${date(e.created_at)}</small>${fmt(e.message)}<form method="post" action="/admin/garden/${e.id}/delete">${token(req)}<button>DELETE NOTE</button></form></div>`).join('')||'<p>No published notes yet.</p>'}</div>`))});
app.post('/admin/garden/:id/approve',admin,check,(req,res)=>{db.prepare('UPDATE garden_entries SET approved=1 WHERE id=?').run(req.params.id);res.redirect('/admin')});
app.post('/admin/garden/:id/delete',admin,check,(req,res)=>{db.prepare('DELETE FROM garden_entries WHERE id=?').run(req.params.id);res.redirect(req.get('referer')?.includes('/admin/garden')?'/admin/garden':'/admin')});
app.post('/admin/logout',admin,check,(req,res)=>req.session.destroy(err=>err?res.sendStatus(500):res.redirect('/')));
// Digital mixtapes use Spotify links and keep article references instead of copies.
function mixtapeTracks(id) {
  return db.prepare('SELECT t.*, a.title AS article_title FROM mixtape_tracks t LEFT JOIN articles a ON a.id=t.article_id WHERE t.mixtape_id=? ORDER BY t.position').all(id);
}

function mixtapeCard(m) {
  return `<article class="article-card mixtape-card">${m.image?`<img class="mixtape-cover" src="${esc(m.image)}" alt="Mixtape cover">`:''}<div class="meta">MIXTAPE // BY ${esc(m.curator)}</div><h2><a href="/mixtapes/${m.id}">${esc(m.title)}</a></h2><p>${esc(m.description)}</p><a class="read" href="/mixtapes/${m.id}">LISTEN & READ →</a></article>`;
}

function mixtapeContent(m) {
  return `<article class="article-full"><a href="/mixtapes">← BACK TO DIGITAL MIXTAPES</a>
    ${m.image?`<img class="mixtape-detail-cover" src="${esc(m.image)}" alt="Mixtape cover">`:''}
    <div class="meta">CURATED BY ${esc(m.curator)} // ${date(m.created_at)}</div>
    <h2>${esc(m.title)}</h2><div class="prose">${fmt(m.description)}</div>
    <h3 class="section-heading">TRACKLIST</h3>
    ${mixtapeTracks(m.id).map((t,i)=>`<section class="mixtape-track"><h3>${i+1}. ${esc(t.title)}</h3>
      ${t.artist?`<p class="meta">${esc(t.artist)}</p>`:''}${spotifyPlayer(t.spotify_url)}
      ${t.note?fmt(t.note):''}
      ${t.article_title?`<a class="read" href="/article/${t.article_id}">READ: ${esc(t.article_title)} →</a>`:''}
    </section>`).join('')}</article>`;
}

// Use a reusable track form for new mixtapes and edits.
function trackFields(articles,t={}) {
  return `<fieldset class="mixtape-track-form"><legend>TRACK <span class="track-number"></span></legend>
    <label>SONG TITLE<input name="trackTitle[]" maxlength="160" value="${esc(t.title)}"></label>
    <label>ARTIST<input name="trackArtist[]" maxlength="100" value="${esc(t.artist)}"></label>
    <label>SPOTIFY SONG LINK<input name="trackSpotify[]" type="url" maxlength="500" placeholder="https://open.spotify.com/track/..." value="${esc(t.spotify_url)}"></label>
    <label>PERSONAL NOTE (OPTIONAL)<textarea name="trackNote[]" rows="4" maxlength="2000">${esc(t.note)}</textarea></label>
    <label>LINK AN EXISTING ARTICLE (OPTIONAL)<select name="trackArticle[]"><option value="">NONE</option>${articles.map(a=>`<option value="${a.id}" ${String(t.article_id)===String(a.id)?'selected':''}>${esc(a.title)} — ${esc(a.author)}</option>`).join('')}</select></label>
    <div class="track-actions"><button type="button" class="track-up">↑ MOVE UP</button><button type="button" class="track-down">↓ MOVE DOWN</button><button type="button" class="track-remove">REMOVE TRACK</button></div></fieldset>`;
}

function mixtapeEditor(req,m={},isAdmin=false) {
  const articles=db.prepare('SELECT id,title,author FROM articles ORDER BY id DESC').all();
  const tracks=m.id?mixtapeTracks(m.id):[{}];
  const action=isAdmin?(m.id?'/admin/mixtapes/'+m.id+'/edit':'/admin/mixtapes/new'):'/mixtapes/submit';
  return shell(req,m.id?'Edit Mixtape':'Create Mixtape',`<div class="admin"><h2>${m.id?'EDIT MIXTAPE':'MAKE A DIGITAL MIXTAPE'}</h2>
    <p>${isAdmin?'Curate and publish a mixtape.':'Share your songs and the stories behind them. Submissions appear after webmaster approval.'}</p>
    <form method="post" action="${action}" enctype="multipart/form-data">${token(req)}
      <label>MIXTAPE NAME<input name="title" required maxlength="160" value="${esc(m.title)}"></label>
      <label>CURATOR NAME<input name="curator" required maxlength="80" value="${esc(m.curator|| (isAdmin?'Webmaster':''))}"></label>
      <label>DESCRIPTION<textarea name="description" rows="5" maxlength="2000" required>${esc(m.description)}</textarea></label>
      ${m.image?`<img class="mixtape-preview-cover" src="${esc(m.image)}" alt="Current cover">`:''}
      <label>${m.image?'REPLACE':'UPLOAD'} COVER PICTURE (OPTIONAL, MAX 5MB)<input type="file" name="image" accept="image/jpeg,image/png,image/gif,image/webp"></label>
      <h3>TRACKLIST</h3><p class="hint">Add songs in listening order. Paste a Spotify song link, or select an article with a Spotify song already attached. Existing articles stay published in their original location.</p>
      <div id="mixtape-tracks">${tracks.map(t=>trackFields(articles,t)).join('')}</div>
      <template id="track-template">${trackFields(articles)}</template>
      <p><button id="add-track" type="button">+ ADD TRACK</button> <span class="hint" id="track-count"></span></p>
      ${isAdmin?'':'<div class="garden-trap" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>'}
      <button type="submit">${isAdmin?(m.id?(m.approved?'SAVE CHANGES':'APPROVE & PUBLISH'):'PUBLISH MIXTAPE'):'SUBMIT FOR APPROVAL'} →</button>
    </form>${isAdmin&&m.id?`<form method="post" action="/admin/mixtapes/${m.id}/delete">${token(req)}<button>${m.approved?'DELETE MIXTAPE':'REJECT SUBMISSION'}</button></form>`: ''}<p><a href="${isAdmin?'/admin':'/mixtapes'}">← BACK</a></p></div><script src="/mixtapes.js" defer></script>`);
}

// Validate every track and only accept Spotify track links.
function mixtapeFields(body) {
  const clean=v=>typeof v==='string'?v.trim():'';
  const title=clean(body.title),curator=clean(body.curator),description=clean(body.description);
  if(!title||title.length>160||!curator||curator.length>80||!description||description.length>2000) return null;
  const array=v=>Array.isArray(v)?v:typeof v==='string'?[v]:[];
  const titles=array(body.trackTitle),artists=array(body.trackArtist),urls=array(body.trackSpotify),notes=array(body.trackNote),links=array(body.trackArticle);
  if(!titles.length||titles.length>20||![artists,urls,notes,links].every(a=>a.length===titles.length)) return null;
  const tracks=[];
  for(let i=0;i<titles.length;i++){
    const raw=clean(urls[i]),id=clean(links[i]);
    if(id&&!/^\d+$/.test(id)) return null;
    const article=id?db.prepare('SELECT id,title,spotify_url FROM articles WHERE id=?').get(id):null;
    if(id&&!article) return null;
    const url=spotifyURL(raw||article?.spotify_url,'track');
    const song=clean(titles[i])||article?.title,artist=clean(artists[i]),note=clean(notes[i]);
    if(!song||song.length>160||artist.length>100||note.length>2000||!url||(!artist&&!article)) return null;
    tracks.push({title:song,artist,spotify_url:url,note,article_id:article?.id||null});
  }
  return {title,curator,description,tracks};
}

// Save the mixtape and its ordered tracks in one transaction.
function saveMixtape(fields,image,approved,id=null) {
  return db.transaction(()=>{
    if(id){
      db.prepare('UPDATE mixtapes SET title=?,curator=?,description=?,image=?,approved=? WHERE id=?').run(fields.title,fields.curator,fields.description,image,approved,id);
      db.prepare('DELETE FROM mixtape_tracks WHERE mixtape_id=?').run(id);
    }else{
      id=Number(db.prepare('INSERT INTO mixtapes(title,curator,description,image,approved) VALUES(?,?,?,?,?)').run(fields.title,fields.curator,fields.description,image,approved).lastInsertRowid);
    }
    const add=db.prepare('INSERT INTO mixtape_tracks(mixtape_id,position,title,artist,spotify_url,note,article_id) VALUES(?,?,?,?,?,?,?)');
    fields.tracks.forEach((t,i)=>add.run(id,i+1,t.title,t.artist,t.spotify_url,t.note,t.article_id));
    return id;
  })();
}

function mixtapeCheck(req,res,next){
  if(req.body.csrf!==csrf(req)){cleanup(req);return res.sendStatus(403)}
  next();
}

function invalidMixtape(req,res){
  cleanup(req);
  res.status(400).send(shell(req,'Invalid Mixtape','<div class="admin"><h2>CHECK YOUR MIXTAPE</h2><p>Provide a name, curator and description, and 1–20 valid tracks. Each track needs a Spotify song link (or an article with a Spotify song), a title and artist unless linked to an article.</p><p>Go back and check your fields.</p></div>'));
}

function removeMixtapeImage(image){
  if(image)try{fs.unlinkSync(path.join(uploadDir,path.basename(image)))}catch{}
}

app.get('/mixtapes.js',(req,res)=>res.sendFile(path.resolve('mixtapes.js')));
app.get('/mixtapes',(req,res)=>{
  const mixes=db.prepare('SELECT * FROM mixtapes WHERE approved=1 ORDER BY id DESC').all();
  const reflections=db.prepare('SELECT * FROM articles WHERE in_mixtapes=1 AND spotify_url IS NOT NULL ORDER BY id DESC').all();
  res.send(shell(req,'Digital Mixtapes',`<section class="garden-intro"><div class="garden-stamp">♫ MUSIC FROM OUR COMMUNITY ♫</div><h2>DIGITAL MIXTAPES</h2><p>A collection of songs, stories, and memories. Make someone a mixtape or discover what music means to someone else.</p><a class="read" href="/mixtapes/submit">+ MAKE A MIXTAPE</a></section>
    <div class="section-heading"><h2>♫ COMMUNITY MIXTAPES</h2></div><div class="articles">${mixes.map(mixtapeCard).join('')||'<p>No mixtapes yet. Make the first one!</p>'}</div>
    ${reflections.length?`<div class="section-heading"><h2>♫ SONG REFLECTIONS</h2></div><div class="articles">${reflections.map(articleCard).join('')}</div>`:''}`));
});
app.get('/mixtapes/submit',(req,res)=>res.send(mixtapeEditor(req)));
app.get('/mixtapes/thanks',(req,res)=>res.send(shell(req,'Mixtape Submitted','<div class="welcome"><h2>THANK YOU FOR SHARING!</h2><p>Your mixtape is waiting for webmaster approval.</p><a href="/mixtapes">← BACK TO DIGITAL MIXTAPES</a></div>')));
app.get('/mixtapes/:id',(req,res)=>{
  const m=db.prepare('SELECT * FROM mixtapes WHERE id=? AND approved=1').get(req.params.id);
  if(!m)return res.sendStatus(404);
  res.send(shell(req,m.title,mixtapeContent(m)));
});
app.post('/mixtapes/submit',submissionLimit,upload.single('image'),validateUpload,mixtapeCheck,(req,res)=>{
  if(req.body.website){cleanup(req);return res.redirect(303,'/mixtapes/thanks')}
  const fields=mixtapeFields(req.body);
  if(!fields)return invalidMixtape(req,res);
  saveMixtape(fields,req.file?'/uploads/'+req.file.filename:null,0);
  res.redirect(303,'/mixtapes/thanks');
});

// The webmaster can publish, review, edit or remove mixtapes.
function mixtapeAdminSection(){
  const pending=db.prepare('SELECT * FROM mixtapes WHERE approved=0 ORDER BY id DESC').all();
  const published=db.prepare('SELECT * FROM mixtapes WHERE approved=1 ORDER BY id DESC').all();
  return `<h3>DIGITAL MIXTAPES</h3><p><a class="read" href="/admin/mixtapes/new">+ CREATE MIXTAPE</a></p>
    <h3>MIXTAPES AWAITING APPROVAL (${pending.length})</h3>${pending.map(m=>`<div class="comment"><b>${esc(m.title)}</b> BY ${esc(m.curator)}<p>${esc(m.description)}</p><a href="/admin/mixtapes/${m.id}/edit">REVIEW / EDIT →</a></div>`).join('')||'<p>No mixtapes awaiting approval.</p>'}
    <h3>PUBLISHED MIXTAPES</h3>${published.map(m=>`<div class="admin-row"><b>${esc(m.title)}</b> <a href="/mixtapes/${m.id}">VIEW</a> <a href="/admin/mixtapes/${m.id}/edit">EDIT</a></div>`).join('')||'<p>No published mixtapes yet.</p>'}`;
}
app.get('/admin/mixtapes/new',admin,(req,res)=>res.send(mixtapeEditor(req,{},true)));
app.post('/admin/mixtapes/new',admin,upload.single('image'),validateUpload,mixtapeCheck,(req,res)=>{
  const fields=mixtapeFields(req.body);
  if(!fields)return invalidMixtape(req,res);
  saveMixtape(fields,req.file?'/uploads/'+req.file.filename:null,1);
  res.redirect(303,'/admin');
});
app.get('/admin/mixtapes/:id/edit',admin,(req,res)=>{
  const m=db.prepare('SELECT * FROM mixtapes WHERE id=?').get(req.params.id);
  if(!m)return res.sendStatus(404);
  res.send(mixtapeEditor(req,m,true));
});
app.post('/admin/mixtapes/:id/edit',admin,upload.single('image'),validateUpload,mixtapeCheck,(req,res)=>{
  const m=db.prepare('SELECT * FROM mixtapes WHERE id=?').get(req.params.id);
  if(!m){cleanup(req);return res.sendStatus(404)}
  const fields=mixtapeFields(req.body);
  if(!fields)return invalidMixtape(req,res);
  saveMixtape(fields,req.file?'/uploads/'+req.file.filename:m.image,1,m.id);
  if(req.file)removeMixtapeImage(m.image);
  res.redirect(303,'/admin');
});
app.post('/admin/mixtapes/:id/delete',admin,check,(req,res)=>{
  const m=db.prepare('SELECT * FROM mixtapes WHERE id=?').get(req.params.id);
  if(!m)return res.sendStatus(404);
  db.transaction(()=>{
    db.prepare('DELETE FROM mixtape_tracks WHERE mixtape_id=?').run(m.id);
    db.prepare('DELETE FROM mixtapes WHERE id=?').run(m.id);
  })();
  removeMixtapeImage(m.image);
  res.redirect(303,'/admin');
});

// Handle unexpected errors and failed uploads.
app.use((err,req,res,next)=>{console.error(err);res.status(err instanceof multer.MulterError?400:500).send(err instanceof multer.MulterError?'Upload failed: check image size (5MB maximum).':'Server error');});
app.listen(port,'0.0.0.0',()=>console.log(`Your webzine is running at http://localhost:${port}`));
