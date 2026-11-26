/* ====================== 音效（Web Audio API，不需要外部檔案） ====================== */
const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) audioCtx = new AudioCtx();
}
function playTone(type, freq, duration, vol = 0.1) {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.01, t + duration);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + duration);
}
function sfx(name) {
  ensureAudio();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  switch (name) {
    case 'shoot': playTone('square', 300, 0.06, 0.08); break;
    case 'shootShotgun': playTone('square', 120, 0.1, 0.1); break;
    case 'shootMG': playTone('square', 400, 0.03, 0.05); break;
    case 'pickup': playTone('sine', 900, 0.12, 0.1); playTone('sine', 1200, 0.12, 0.08); break;
    case 'gem': playTone('sine', 1400, 0.1, 0.12); break;
    case 'hit': playTone('sawtooth', 100, 0.15, 0.15); break;
    case 'die': playTone('sawtooth', 60, 0.6, 0.2); break;
    case 'levelup': playTone('sine', 500, 0.1, 0.1); setTimeout(()=>playTone('sine', 700,0.1,0.1),120); setTimeout(()=>playTone('sine',1000,0.3,0.15),240); break;
    case 'ability': playTone('sine', 1600, 0.15, 0.12); break;
  }
}

/* ====================== 工具 ====================== */
const $ = (id) => document.getElementById(id);
const canvas = $('gameCanvas');
const ctx = canvas.getContext('2d');

const MAP_W = 1600;
const MAP_H = 1000;
const CAMERA = { x: 0, y: 0 };

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function dist(x1,y1,x2,y2){ return Math.hypot(x2-x1, y2-y1); }
function rectIntersect(r1,r2){ return r1.x < r2.x+r2.w && r1.x+r1.w > r2.x && r1.y < r2.y+r2.h && r1.y+r1.h > r2.y; }
function circleRect(cx, cy, r, rx, ry, rw, rh){
  const closestX = clamp(cx, rx, rx+rw);
  const closestY = clamp(cy, ry, ry+rh);
  return dist(cx,cy,closestX,closestY) < r;
}

/* ====================== 輸入 ====================== */
const keys = {};
window.addEventListener('keydown', e => {
  if(['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
});
window.addEventListener('keyup', e => keys[e.code] = false);

// x/y 為畫布座標；世界座標隨相機即時換算，瞄準方向 = 玩家到滑鼠的連線
const mouse = {
  x: 0, y: 0, down: false,
  get worldX(){ return this.x + CAMERA.x; },
  get worldY(){ return this.y + CAMERA.y; }
};
canvas.addEventListener('mousemove', e => {
  const rect = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - rect.left) * (canvas.width / rect.width);
  mouse.y = (e.clientY - rect.top) * (canvas.height / rect.height);
});
canvas.addEventListener('mousedown', () => { mouse.down = true; });
canvas.addEventListener('mouseup', () => { mouse.down = false; });
window.addEventListener('blur', () => {
  for (const code of Object.keys(keys)) keys[code] = false;
  mouse.down = false;
});

/* ====================== 實體基礎 ====================== */
class Entity {
  constructor(x,y,r){ this.x=x; this.y=y; this.r=r||10; this.dead=false; }
  draw(cx,cy){}
}

/* ====================== 牆壁 ====================== */
class Wall {
  constructor(x,y,w,h){ this.x=x; this.y=y; this.w=w; this.h=h; }
  draw(cx,cy){
    ctx.fillStyle='#3a3f4b';
    ctx.fillRect(this.x-cx, this.y-cy, this.w, this.h);
    ctx.strokeStyle='#555';
    ctx.strokeRect(this.x-cx, this.y-cy, this.w, this.h);
  }
}

/* ====================== 玩家 ====================== */
class Player extends Entity {
  constructor(){
    super(100,100,12);
    this.hp = 5; this.maxHp = 5;
    this.weight = 0; // 0~100+
    this.gems = 0;
    this.carriedGemValues = [];
    this.speed = 3.2;
    this.invincible = 0;
    this.abilities = { invincible:0, infiniteAmmo:0, speedBoost:0, heal:0 };
    this.weapons = [
      { type:'pistol', name:'手槍', weight:2, ammo: Infinity, maxAmmo: Infinity, cooldown:500, damage:1, spread:0, bulletSpeed:10 },
      { type:'shotgun', name:'散彈槍', weight:6, ammo: 24, maxAmmo: 24, cooldown:900, damage:2, spread:0.35, bulletSpeed:11, pellets:5 },
      { type:'mg', name:'連發槍', weight:10, ammo: 60, maxAmmo: 60, cooldown:120, damage:1, spread:0.12, bulletSpeed:13 },
    ];
    this.cur = 0; // index
    this.shootTimer = 0;
    this.flash = 0;
  }
  get weapon(){ return this.weapons[this.cur]; }
  get totalWeight(){
    let w = this.weight + this.weapon.weight;
    // 應用加速能力不影響負重數值，只影響移動速度
    return w;
  }
  get speedMultiplier(){
    // 軟上限：超過 50 開始減速；硬上限：超過 120 完全動不了
    if (this.totalWeight >= 120) return 0;
    if (this.totalWeight <= 50) return this.abilities.speedBoost>0 ? 1.5 : 1.0;
    // 50~120 線性下降到 0.25
    const t = (this.totalWeight - 50) / 70;
    let m = 1 - t * 0.75;
    m = Math.max(0.25, m);
    if (this.abilities.speedBoost>0) m *= 1.5;
    return m;
  }
  move(dx, dy, walls, dt){
    if (this.speedMultiplier <= 0) return;
    const spd = this.speed * this.speedMultiplier * dt / (1000/60);
    let nx = this.x + dx * spd;
    let ny = this.y + dy * spd;
    // X
    if (!this.wallCollision(nx, this.y, walls)) this.x = nx;
    // Y
    if (!this.wallCollision(this.x, ny, walls)) this.y = ny;
    // clamp to map
    this.x = clamp(this.x, this.r, MAP_W - this.r);
    this.y = clamp(this.y, this.r, MAP_H - this.r);
  }
  wallCollision(x, y, walls){
    for (const w of walls){
      if (circleRect(x, y, this.r, w.x, w.y, w.w, w.h)) return true;
    }
    return false;
  }
  shoot(bullets){
    const w = this.weapon;
    if (w.ammo <= 0 && !this.abilities.infiniteAmmo) return false;
    const now = Date.now();
    if (now - this.shootTimer < w.cooldown) return false;
    this.shootTimer = now;
    const angle = Math.atan2(mouse.worldY - this.y, mouse.worldX - this.x);
    const pellets = w.pellets || 1;
    for (let i=0; i<pellets; i++){
      const a = angle + (Math.random()-0.5) * w.spread * 2;
      bullets.push(new Bullet(this.x, this.y, Math.cos(a)*w.bulletSpeed, Math.sin(a)*w.bulletSpeed, w.damage, 'player', 5));
    }
    if (!this.abilities.infiniteAmmo) w.ammo--;
    sfx(w.type==='shotgun'?'shootShotgun': w.type==='mg'?'shootMG':'shoot');
    this.flash = 6;
    return true;
  }
  dropGem(){
    if (this.gems > 0){
      const droppedValue = this.carriedGemValues.pop();
      this.gems--;
      this.weight = Math.max(0, this.weight - 5);
      this.score = Math.max(0, (this.score || 0) - droppedValue);
      const droppedGem = new Gem(this.x, this.y, droppedValue);
      droppedGem.pickupDelay = 750;
      gems.push(droppedGem);
      sfx('gem');
      return true;
    }
    return false;
  }
  addGem(value){
    this.gems++;
    this.carriedGemValues.push(value);
    this.weight += 5;
    this.score += value;
    sfx('gem');
  }
  takeDamage(){
    if (this.invincible > 0 || this.abilities.invincible > 0) return false;
    this.hp--;
    this.invincible = 60; // 1 second at 60fps approx (actually time-based below)
    this.invincible = 1000; // ms
    this.flash = 15;
    $('gameContainer').classList.add('shake');
    setTimeout(()=>$('gameContainer').classList.remove('shake'), 400);
    sfx('hit');
    $('hitFlash').style.display = 'block';
    setTimeout(()=>$('hitFlash').style.display='none', 120);
    return true;
  }
  update(dt, walls){
    // input move
    let dx=0, dy=0;
    if (keys['KeyW']||keys['ArrowUp']) dy=-1;
    if (keys['KeyS']||keys['ArrowDown']) dy=1;
    if (keys['KeyA']||keys['ArrowLeft']) dx=-1;
    if (keys['KeyD']||keys['ArrowRight']) dx=1;
    if (dx!==0 || dy!==0){
      const len = Math.hypot(dx,dy);
      this.move(dx/len, dy/len, walls, dt);
    }
    // auto fire when holding
    if (mouse.down) this.shoot(bullets);
    // timers
    if (this.shootTimer > 0 && Date.now() - this.shootTimer > 2000) this.shootTimer = 0; // safety
    if (this.invincible > 0){ this.invincible -= dt; if (this.invincible<0) this.invincible=0; }
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt / (1000/60));
    // abilities decay
    for (const k in this.abilities){
      if (this.abilities[k] > 0){
        this.abilities[k] -= dt;
        if (this.abilities[k] < 0) this.abilities[k] = 0;
      }
    }
    // score tick
    this.score = this.score || 0;
  }
  draw(cx, cy){
    ctx.save();
    ctx.translate(this.x - cx, this.y - cy);
    if (this.invincible > 0 && Math.floor(Date.now()/80)%2){
      ctx.globalAlpha = 0.4;
    }
    // body
    ctx.fillStyle = '#00d2ff';
    ctx.beginPath(); ctx.arc(0,0,this.r,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke();
    // direction indicator
    const angle = Math.atan2(mouse.worldY - this.y, mouse.worldX - this.x);
    ctx.beginPath();
    ctx.moveTo(0,0);
    ctx.lineTo(Math.cos(angle)*(this.r+6), Math.sin(angle)*(this.r+6));
    ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke();
    // weight overlay ring
    const w = this.totalWeight;
    if (w > 50){
      ctx.beginPath();
      ctx.arc(0,0, this.r+6, -Math.PI/2, -Math.PI/2 + (Math.PI*2)*(w/120));
      ctx.strokeStyle = w>100?'#f44336': w>80?'#ff9800':'#4caf50';
      ctx.lineWidth = 3; ctx.stroke();
    }
    ctx.restore();
  }
}

/* ====================== 寶石 ====================== */
class Gem extends Entity {
  constructor(x,y,value=10){
    super(x,y,8);
    this.value = value;
    this.bob = Math.random()*Math.PI*2;
    this.pickupDelay = 0;
  }
  update(dt){
    this.bob += 0.05 * dt / (1000/60);
    this.pickupDelay = Math.max(0, this.pickupDelay - dt);
  }
  draw(cx,cy){
    const yy = this.y + Math.sin(this.bob)*4;
    ctx.save(); ctx.translate(this.x-cx, yy-cy);
    ctx.fillStyle='#ffd700';
    ctx.beginPath();
    for(let i=0;i<4;i++){
      const a = (Math.PI/2)*i - Math.PI/4;
      ctx.lineTo(Math.cos(a)*7, Math.sin(a)*7);
      ctx.lineTo(Math.cos(a+Math.PI/4)*3.5, Math.sin(a+Math.PI/4)*3.5);
    }
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle='#fff'; ctx.stroke();
    ctx.restore();
  }
}

/* ====================== 武器拾取 ====================== */
class WeaponPickup extends Entity {
  constructor(x,y,type){
    super(x,y,10);
    this.type = type;
    const info = {pistol:{name:'手槍',color:'#4caf50'},shotgun:{name:'散彈槍',color:'#ff9800'},mg:{name:'連發槍',color:'#f44336'}}[type];
    this.name = info.name; this.color = info.color;
  }
  draw(cx,cy){
    ctx.save(); ctx.translate(this.x-cx, this.y-cy);
    ctx.fillStyle = this.color;
    ctx.beginPath(); ctx.arc(0,0,9,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke();
    ctx.fillStyle='#000'; ctx.font='bold 10px sans-serif'; ctx.textAlign='center';
    const t = {pistol:'P',shotgun:'S',mg:'M'}[this.type];
    ctx.fillText(t, 0, 3);
    ctx.restore();
  }
}

/* ====================== 子彈 ====================== */
class Bullet extends Entity {
  constructor(x,y,vx,vy,damage,owner,life=60){
    super(x,y,4);
    this.vx=vx; this.vy=vy; this.damage=damage; this.owner=owner;
    this.life = life;
  }
  update(walls, dt){
    const frameScale = dt / (1000/60);
    this.x += this.vx * frameScale; this.y += this.vy * frameScale;
    this.life -= frameScale;
    // wall collision
    for (const w of walls){
      if (rectIntersect({x:this.x-4,y:this.y-4,w:8,h:8}, w)){
        this.dead = true; break;
      }
    }
    if (this.x<0||this.x>MAP_W||this.y<0||this.y>MAP_H) this.dead = true;
  }
  draw(cx,cy){
    ctx.save(); ctx.translate(this.x-cx, this.y-cy);
    ctx.fillStyle = this.owner==='player' ? '#00d2ff' : '#ff4444';
    ctx.beginPath(); ctx.arc(0,0,this.r,0,Math.PI*2); ctx.fill();
    ctx.restore();
  }
}

/* ====================== 敵人 ====================== */
class Enemy extends Entity {
  constructor(x,y,type){
    super(x,y,13);
    this.type = type; // patrol, chase, shooter, sniper
    this.hp = type==='sniper'?2:1;
    this.maxHp = this.hp;
    this.speed = type==='sniper'?1.2: type==='chase'?1.8:1.5;
    this.shootTimer = 0;
    this.shootInterval = type==='shooter'?1100: type==='sniper'?1600: 0;
    this.patrolDir = Math.random()*Math.PI*2;
    this.patrolTimer = 0;
    this.color = type==='sniper'?'#ff6b6b': type==='shooter'?'#ffa726':'#ff4444';
  }
  update(player, walls, bullets, dt){
    const frameScale = dt / (1000/60);
    // movement
    if (this.type==='patrol'){
      this.patrolTimer += dt;
      if (this.patrolTimer > 2000){ this.patrolDir = Math.random()*Math.PI*2; this.patrolTimer=0; }
      let dx = Math.cos(this.patrolDir), dy = Math.sin(this.patrolDir);
      let nx = this.x + dx*this.speed*frameScale, ny = this.y + dy*this.speed*frameScale;
      if (!this.wallCollision(nx, this.y, walls)) this.x = nx;
      if (!this.wallCollision(this.x, ny, walls)) this.y = ny;
      // bounce at map edge
      if (this.x<this.r||this.x>MAP_W-this.r) this.patrolDir = Math.PI - this.patrolDir;
      if (this.y<this.r||this.y>MAP_H-this.r) this.patrolDir = -this.patrolDir;
    } else if (this.type==='chase' || this.type==='shooter' || this.type==='sniper'){
      const ang = Math.atan2(player.y - this.y, player.x - this.x);
      // shooter/sniper keep some distance
      const d = dist(this.x,this.y,player.x,player.y);
      const wantClose = this.type==='chase' || d > (this.type==='sniper'?260:160);
      if (wantClose){
        let dx = Math.cos(ang), dy = Math.sin(ang);
        let nx = this.x + dx*this.speed*frameScale, ny = this.y + dy*this.speed*frameScale;
        if (!this.wallCollision(nx, this.y, walls)) this.x = nx;
        if (!this.wallCollision(this.x, ny, walls)) this.y = ny;
      }
    }
    // shooting
    if ((this.type==='shooter'||this.type==='sniper') && this.shootInterval){
      this.shootTimer -= dt;
      if (this.shootTimer <= 0){
        this.shootTimer = this.shootInterval + (Math.random()*400 - 200);
        const ang = Math.atan2(player.y - this.y, player.x - this.x);
        const sp = this.type==='sniper'?16:9;
        bullets.push(new Bullet(this.x, this.y, Math.cos(ang)*sp, Math.sin(ang)*sp, 1, 'enemy', this.type==='sniper'?100:50));
      }
    }
    // wall clamp
    this.x = clamp(this.x, this.r, MAP_W-this.r);
    this.y = clamp(this.y, this.r, MAP_H-this.r);
  }
  wallCollision(x,y,walls){
    for (const w of walls) if (circleRect(x,y,this.r, w.x,w.y,w.w,w.h)) return true;
    return false;
  }
  draw(cx,cy){
    ctx.save(); ctx.translate(this.x-cx, this.y-cy);
    ctx.fillStyle = this.color;
    ctx.beginPath(); ctx.arc(0,0,this.r,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke();
    // hp bar
    if (this.hp < this.maxHp){
      ctx.fillStyle='#222'; ctx.fillRect(-14, -20, 28, 5);
      ctx.fillStyle='#ff4444'; ctx.fillRect(-14, -20, 28*(this.hp/this.maxHp), 5);
    }
    // type marker
    ctx.fillStyle='#fff'; ctx.font='bold 10px sans-serif'; ctx.textAlign='center';
    ctx.fillText(this.type==='sniper'?'S': this.type==='shooter'?'!':'', 0, 3);
    ctx.restore();
  }
}

/* ====================== 粒子 ====================== */
class Particle extends Entity {
  constructor(x,y,color){
    super(x,y,3);
    this.vx = (Math.random()-0.5)*8;
    this.vy = (Math.random()-0.5)*8;
    this.life = 30; this.color = color;
  }
  update(dt){
    const frameScale = dt / (1000/60);
    this.x += this.vx * frameScale;
    this.y += this.vy * frameScale;
    this.life -= frameScale;
    const damping = Math.pow(0.9, frameScale);
    this.vx *= damping;
    this.vy *= damping;
  }
  draw(cx,cy){
    ctx.save(); ctx.translate(this.x-cx, this.y-cy);
    ctx.fillStyle=this.color; ctx.globalAlpha=this.life/30;
    ctx.fillRect(-2,-2,4,4);
    ctx.restore();
  }
}

/* ====================== 能力道具 ====================== */
class PowerUp extends Entity {
  constructor(x,y,kind){
    super(x,y,10);
    this.kind = kind; // invincible, infiniteAmmo, speedBoost, heal
    const info = {invincible:{name:'無敵',icon:'🛡️',color:'#00d2ff'},infiniteAmmo:{name:'無限彈藥',icon:'💥',color:'#ffeb3b'},speedBoost:{name:'加速',icon:'⚡',color:'#69f0ae'},heal:{name:'回血',icon:'❤️',color:'#f48fb1'}}[kind];
    this.name=info.name; this.icon=info.icon; this.color=info.color;
  }
  draw(cx,cy){
    ctx.save(); ctx.translate(this.x-cx, this.y-cy);
    ctx.fillStyle=this.color; ctx.beginPath(); ctx.arc(0,0,10,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='#fff'; ctx.stroke();
    ctx.fillStyle='#000'; ctx.font='bold 12px sans-serif'; ctx.textAlign='center'; ctx.fillText(this.icon,0,4);
    ctx.restore();
  }
}

/* ====================== 遊戲狀態 ====================== */
let state = 'MENU'; // MENU, PLAYING, TRANSITION, GAMEOVER, VICTORY
let levelIndex = 0;
let player = null;
let walls = [], gems = [], weapons = [], enemies = [], bullets = [], particles = [], powerups = [];
let levelStartTime = 0;
let score = 0;
let cameraLerp = 0.1;

const LEVELS = [
  {
    name: '關卡 1：教學區',
    sub: '熟悉移動與射擊，寶石較少且安全',
    walls: [
      {x:300,y:200,w:200,h:20},{x:500,y:400,w:20,h:200},
      {x:900,y:150,w:200,h:20},{x:1100,y:500,w:20,h:200},
      {x:400,y:700,w:300,h:20},{x:1300,y:300,w:20,h:250}
    ],
    gems: [
      {x:450,y:300,value:10},{x:650,y:480,value:10},{x:1000,y:250,value:15},
      {x:800,y:750,value:20},{x:1450,y:400,value:15},{x:300,y:600,value:10}
    ],
    weapons: [
      {x:700,y:300,type:'shotgun',ammo:24},
      {x:1200,y:600,type:'mg',ammo:60}
    ],
    enemies: [
      {x:600,y:350,type:'patrol'},{x:1000,y:400,type:'patrol'},{x:450,y:750,type:'chase'}
    ],
    end: {x:1480, y:850},
    start: {x:120, y:120}
  },
  {
    name: '關卡 2：敵人增多',
    sub: '子彈變快，高風險寶石區出現',
    walls: [
      {x:200,y:300,w:20,h:400},{x:450,y:100,w:300,h:20},
      {x:750,y:400,w:20,h:300},{x:1000,y:200,w:250,h:20},
      {x:1250,y:500,w:20,h:300},{x:300,y:800,w:400,h:20}
    ],
    gems: [
      {x:550,y:200,value:20},{x:850,y:550,value:25},{x:1100,y:350,value:20},
      {x:400,y:880,value:30},{x:1300,y:650,value:25},{x:200,y:450,value:15},
      {x:950,y:850,value:20},{x:600,y:600,value:30}
    ],
    weapons: [
      {x:300,y:500,type:'shotgun',ammo:24},
      {x:1050,y:500,type:'mg',ammo:60}
    ],
    enemies: [
      {x:400,y:200,type:'patrol'},{x:800,y:300,type:'shooter'},{x:1100,y:450,type:'patrol'},
      {x:500,y:700,type:'chase'},{x:1300,y:300,type:'shooter'},{x:350,y:400,type:'patrol'}
    ],
    end: {x:1480, y:850},
    start: {x:120, y:120}
  },
  {
    name: '關卡 3：密集彈幕',
    sub: '狙擊手與快速射手，把握時機前進',
    walls: [
      {x:250,y:250,w:20,h:200},{x:500,y:100,w:200,h:20},{x:750,y:300,w:20,h:250},
      {x:1000,y:150,w:150,h:20},{x:1250,y:400,w:20,h:300},{x:400,y:600,w:300,h:20},
      {x:900,y:700,w:200,h:20},{x:200,y:800,w:150,h:20}
    ],
    gems: [
      {x:350,y:350,value:30},{x:650,y:200,value:35},{x:850,y:420,value:30},
      {x:1100,y:250,value:40},{x:500,y:700,value:35},{x:1300,y:550,value:30},
      {x:250,y:850,value:25},{x:700,y:820,value:30}
    ],
    weapons: [
      {x:200,y:400,type:'shotgun',ammo:24},
      {x:1100,y:300,type:'mg',ammo:60}
    ],
    enemies: [
      {x:300,y:300,type:'patrol'},{x:700,y:200,type:'shooter'},{x:1050,y:250,type:'sniper'},
      {x:500,y:650,type:'chase'},{x:1200,y:500,type:'shooter'},{x:850,y:750,type:'patrol'},
      {x:350,y:750,type:'patrol'},{x:1150,y:650,type:'sniper'}
    ],
    end: {x:1480, y:850},
    start: {x:120, y:120}
  }
];

function initLevel(idx){
  const L = LEVELS[idx];
  player = new Player();
  player.x = L.start.x; player.y = L.start.y;
  player.score = score; // carry over
  const T = 40; // 邊界牆厚度（位於地圖外側）
  const border = [
    {x:-T,y:-T,w:MAP_W+2*T,h:T}, {x:-T,y:MAP_H,w:MAP_W+2*T,h:T},
    {x:-T,y:0,w:T,h:MAP_H}, {x:MAP_W,y:0,w:T,h:MAP_H}
  ];
  walls = L.walls.concat(border).map(w => new Wall(w.x,w.y,w.w,w.h));
  gems = L.gems.map(g => new Gem(g.x,g.y,g.value));
  weapons = L.weapons.map(wp => new WeaponPickup(wp.x,wp.y,wp.type));
  // store ammo data on pickup for equip
  weapons.forEach((wp,i)=>{
    wp.ammo = L.weapons[i].ammo;
  });
  enemies = L.enemies.map(e => new Enemy(e.x,e.y,e.type));
  bullets = []; particles = []; powerups = [];
  levelStartTime = Date.now();
  // camera
  CAMERA.x = player.x - canvas.width/2;
  CAMERA.y = player.y - canvas.height/2;
}

function spawnPowerUp(x,y){
  const kinds = ['invincible','infiniteAmmo','speedBoost','heal'];
  const kind = kinds[Math.floor(Math.random()*kinds.length)];
  powerups.push(new PowerUp(x,y,kind));
}

function updateHUD(){
  // hearts
  const hc = $('healthContainer');
  hc.innerHTML = '';
  for(let i=0;i<player.maxHp;i++){
    const div = document.createElement('div');
    div.className = 'heart ' + (i < player.hp ? 'filled' : 'empty');
    hc.appendChild(div);
  }
  // weight
  const w = player.totalWeight;
  const pct = clamp(w/120*100,0,100);
  const wf = $('weightFill');
  wf.style.width = pct + '%';
  wf.className = 'weight-fill ' + (w>100?'danger': w>80?'warn':'');
  $('weightText').textContent = Math.round(w) + '%';
  // weapon
  const weap = player.weapon;
  $('weaponBadge').textContent = weap.name;
  const ammoDisp = weap.ammo === Infinity ? '∞' : weap.ammo;
  $('ammoText').textContent = ammoDisp + ' / ' + (weap.ammo === Infinity ? '∞' : weap.maxAmmo);
  // score & timer
  $('scoreText').textContent = Math.floor(player.score);
  const sec = Math.floor((Date.now() - levelStartTime)/1000);
  $('timerText').textContent = Math.floor(sec/60) + ':' + String(sec%60).padStart(2,'0');
  // abilities
  const ab = $('abilityBar');
  let has = false;
  let html = '';
  for (const k in player.abilities){
    if (player.abilities[k] > 0){
      has = true;
      const info = {invincible:{name:'無敵',icon:'🛡️'},infiniteAmmo:{name:'無限彈藥',icon:'💥'},speedBoost:{name:'加速',icon:'⚡'},heal:{name:'回血',icon:'❤️'}}[k];
      const rem = Math.ceil(player.abilities[k]/1000);
      html += `<div class="ability-item active">
        <div class="ability-icon">${info.icon}</div>
        <div class="ability-timer">${rem}s</div>
      </div>`;
    }
  }
  ab.style.display = has ? 'flex' : 'none';
  ab.innerHTML = (has ? `<div class="label spaced-label">能力</div>` : '') + html;
}

function checkCollisions(dt){
  // player <-> gems
  for (const g of gems){
    if (!g.dead && g.pickupDelay <= 0 && dist(player.x,player.y,g.x,g.y) < player.r + g.r){
      g.dead = true;
      player.addGem(g.value);
      // chance drop powerup
      if (Math.random() < 0.12) spawnPowerUp(g.x, g.y);
    }
  }
  // player <-> weapon pickups
  for (const wp of weapons){
    if (!wp.dead && dist(player.x,player.y,wp.x,wp.y) < player.r + wp.r){
      wp.dead = true;
      // find weapon index
      const idx = player.weapons.findIndex(w => w.type === wp.type);
      if (idx !== -1){
        player.weapons[idx].ammo = wp.ammo;
        player.cur = idx;
        sfx('pickup');
      }
    }
  }
  // player <-> powerups
  for (const p of powerups){
    if (!p.dead && dist(player.x,player.y,p.x,p.y) < player.r + p.r){
      p.dead = true;
      player.abilities[p.kind] = 7000; // 7 seconds
      if (p.kind === 'heal'){ player.hp = Math.min(player.maxHp, player.hp+1); }
      sfx('ability');
    }
  }
  // bullets <-> enemies
  for (const b of bullets){
    if (b.dead) continue;
    if (b.owner === 'player'){
      for (const e of enemies){
        if (!e.dead && dist(b.x,b.y,e.x,e.y) < b.r + e.r){
          b.dead = true;
          e.hp--;
          if (e.hp <= 0){ e.dead = true; player.score += 50; for(let i=0;i<6;i++) particles.push(new Particle(e.x,e.y,e.color)); sfx('gem'); }
          else { for(let i=0;i<3;i++) particles.push(new Particle(e.x,e.y,'#fff')); }
          break;
        }
      }
    } else {
      if (dist(b.x,b.y,player.x,player.y) < b.r + player.r){
        b.dead = true;
        player.takeDamage();
      }
    }
  }
  // player <-> enemies (contact damage)
  for (const e of enemies){
    if (!e.dead && dist(player.x,player.y,e.x,e.y) < player.r + e.r){
      player.takeDamage();
      // knockback
      const ang = Math.atan2(player.y - e.y, player.x - e.x);
      const knockback = 20 * dt / (1000/60);
      player.x += Math.cos(ang)*knockback;
      player.y += Math.sin(ang)*knockback;
    }
  }
  // player <-> end
  const L = LEVELS[levelIndex];
  if (dist(player.x,player.y,L.end.x,L.end.y) < 40){
    finishLevel(true);
  }
}

function finishLevel(won){
  const L = LEVELS[levelIndex];
  const sec = (Date.now() - levelStartTime)/1000;
  // time bonus: faster = more
  const timeBonus = Math.max(0, Math.floor(300 - sec * 10));
  const gemBonus = Math.floor(player.score);
  const hpBonus = player.hp * 30;
  const total = gemBonus + hpBonus + timeBonus;
  score = total; // set score to total for final display? Actually keep running.
  // rating
  let rating = 'C';
  if (total >= 700) rating = 'S';
  else if (total >= 500) rating = 'A';
  else if (total >= 300) rating = 'B';

  if (won){
    if (levelIndex < LEVELS.length - 1){
      showTransition(()=>{
        levelIndex++;
        initLevel(levelIndex);
        state = 'PLAYING';
      }, levelIndex + 1);
    } else {
      showVictory(rating, total, sec);
    }
  } else {
    showGameOver(rating, total);
  }
}

function showTransition(cb, transitionLevelIndex = levelIndex){
  state = 'TRANSITION';
  const L = LEVELS[transitionLevelIndex];
  $('levelTransitionTitle').textContent = L.name;
  $('levelTransitionSub').textContent = L.sub;
  $('levelTransitionOverlay').style.display = 'flex';
  let t = 3;
  const iv = setInterval(()=>{
    t--;
    $('levelTransitionOverlay').querySelector('.hint').textContent = t>0 ? t + ' 秒後自動開始' : '開始！';
    if (t<=0){
      clearInterval(iv);
      $('levelTransitionOverlay').style.display = 'none';
      cb();
    }
  }, 1000);
}

function showGameOver(rating, total){
  state = 'GAMEOVER';
  if (total > getHighScore()) saveHighScore(total);
  $('gameOverRating').textContent = rating;
  $('gameOverRating').className = 'rating ' + rating;
  $('gameOverStats').innerHTML = `
    最終分數：<strong>${Math.floor(total)}</strong><br>
    最高分：<strong>${Math.floor(getHighScore())}</strong>
  `;
  $('gameOverOverlay').style.display = 'flex';
}

function showVictory(rating, total, sec){
  state = 'VICTORY';
  if (total > getHighScore()) saveHighScore(total);
  $('victoryRating').textContent = rating;
  $('victoryRating').className = 'rating ' + rating;
  $('victoryStats').innerHTML = `
    通關時間：<strong>${Math.floor(sec)} 秒</strong><br>
    最終分數：<strong>${Math.floor(total)}</strong><br>
    最高分：<strong>${Math.floor(getHighScore())}</strong>
  `;
  $('victoryOverlay').style.display = 'flex';
}

function showMenu(){ state='MENU'; $('menuOverlay').style.display='flex'; $('gameOverOverlay').style.display='none'; $('victoryOverlay').style.display='none'; }
function showHelp(){ $('helpOverlay').style.display='flex'; }
function hideHelp(){ $('helpOverlay').style.display='none'; }

document.querySelectorAll('[data-action="start"]').forEach(button => button.addEventListener('click', startGame));
document.querySelectorAll('[data-action="show-menu"]').forEach(button => button.addEventListener('click', showMenu));
document.querySelector('[data-action="show-help"]').addEventListener('click', showHelp);
document.querySelector('[data-action="hide-help"]').addEventListener('click', hideHelp);

function startGame(){
  levelIndex = 0;
  score = 0;
  state = 'PLAYING';
  $('menuOverlay').style.display='none';
  $('gameOverOverlay').style.display='none';
  $('victoryOverlay').style.display='none';
  initLevel(0);
  // brief transition into level 1
  showTransition(()=>{ state='PLAYING'; });
}

function getHighScore(){ return localStorage.getItem('gem_hunter_high') || 0; }
function saveHighScore(v){ localStorage.setItem('gem_hunter_high', v); }

/* ====================== 主循環 ====================== */
let last = Date.now();
function loop(){
  const now = Date.now();
  let dt = now - last; last = now;
  if (dt > 100) dt = 100;

  if (state === 'PLAYING'){
    player.update(dt, walls);
    // update entities
    for (const g of gems) if (!g.dead) g.update(dt);
    for (const wp of weapons) if (!wp.dead) /* static */;
    for (const e of enemies) if (!e.dead) e.update(player, walls, bullets, dt);
    for (let i=bullets.length-1;i>=0;i--){ bullets[i].update(walls, dt); if (bullets[i].dead || bullets[i].life<=0) bullets.splice(i,1); }
    for (let i=particles.length-1;i>=0;i--){ particles[i].update(dt); if (particles[i].life<=0) particles.splice(i,1); }
    for (let i=powerups.length-1;i>=0;i--){ if (powerups[i].dead) powerups.splice(i,1); }

    checkCollisions(dt);

    // camera follow
    CAMERA.x = player.x - canvas.width/2;
    CAMERA.y = player.y - canvas.height/2;

    if (player.hp <= 0){
      sfx('die');
      finishLevel(false);
    }
    updateHUD();
  }

  // render
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.save();
  // 各實體的 draw() 已自行減去相機偏移，這裡只有背景格線需要平移
  ctx.save();
  ctx.translate(-CAMERA.x, -CAMERA.y);

  // map bg grid
  ctx.strokeStyle='#1a1c22'; ctx.lineWidth=1;
  const gs = 80;
  const startX = Math.floor(CAMERA.x/gs)*gs;
  const startY = Math.floor(CAMERA.y/gs)*gs;
  for(let x=startX; x<CAMERA.x+canvas.width; x+=gs){ ctx.beginPath(); ctx.moveTo(x, CAMERA.y); ctx.lineTo(x, CAMERA.y+canvas.height); ctx.stroke(); }
  for(let y=startY; y<CAMERA.y+canvas.height; y+=gs){ ctx.beginPath(); ctx.moveTo(CAMERA.x, y); ctx.lineTo(CAMERA.x+canvas.width, y); ctx.stroke(); }
    ctx.restore();

  // walls
  for (const w of walls) w.draw(CAMERA.x, CAMERA.y);

  // end point
  const L = LEVELS[levelIndex];
  ctx.save(); ctx.translate(L.end.x - CAMERA.x, L.end.y - CAMERA.y);
  ctx.fillStyle = '#00d2ff';
  ctx.beginPath(); ctx.arc(0,0,22,0,Math.PI*2); ctx.fill();
  ctx.strokeStyle='#fff'; ctx.lineWidth=3; ctx.stroke();
  ctx.fillStyle='#fff'; ctx.font='bold 14px sans-serif'; ctx.textAlign='center'; ctx.fillText('終點',0,5);
  ctx.restore();

  // entities
  for (const g of gems) if (!g.dead) g.draw(CAMERA.x, CAMERA.y);
  for (const wp of weapons) if (!wp.dead) wp.draw(CAMERA.x, CAMERA.y);
  for (const p of powerups) p.draw(CAMERA.x, CAMERA.y);
  for (const e of enemies) if (!e.dead) e.draw(CAMERA.x, CAMERA.y);
  for (const b of bullets) b.draw(CAMERA.x, CAMERA.y);
  for (const p of particles) p.draw(CAMERA.x, CAMERA.y);

  // player
  if (player) player.draw(CAMERA.x, CAMERA.y);

  requestAnimationFrame(loop);
}

showMenu();
loop();

/* 武器切換快捷鍵 */
window.addEventListener('keydown', e => {
  if (state !== 'PLAYING') return;
  if (e.key === '1'){ player.cur = 0; }
  else if (e.key === '2' && player.weapons[1].ammo >= 0){ player.cur = 1; }
  else if (e.key === '3' && player.weapons[2].ammo >= 0){ player.cur = 2; }
  if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight'){
    player.dropGem();
  }
});
