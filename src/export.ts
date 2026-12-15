import { chromium, type Page } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { money, field, category, allocateTax, serialize, sum, dollars, refundTotal, type Order, type Item } from './model.js';
process.umask(0o077);
const { values } = parseArgs({ args: process.argv.slice(2).filter(a => a !== '--'), options: {
 from:{type:'string'}, to:{type:'string'}, login:{type:'boolean'}, verbose:{type:'boolean',default:false},
 card:{type:'string',multiple:true}, 'exclude-card':{type:'string',multiple:true}, 'allow-unverified-card':{type:'boolean',default:false},
 category:{type:'string',multiple:true}, 'exclude-category':{type:'string',multiple:true},
 'orders-list':{type:'string'}, 'list-only':{type:'boolean',default:false},
} });
function date(s?:string):string { if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0,10)!==s) throw Error('Use valid YYYY-MM-DD dates'); return s; }
const from=date(values.from), to=date(values.to);
if(from>to) throw Error('--from must precede --to');
const cards=(values.card??[]).flatMap(v=>v.split(',')).map(v=>v.trim()).filter(Boolean);
const excludedCards=[...new Set((values['exclude-card']??[]).flatMap(v=>v.split(',')).map(v=>v.trim()).filter(Boolean))];
const categories=(values.category??[]).flatMap(v=>v.split(',')).map(v=>v.trim().toLowerCase());
const excludedCategories=[...new Set((values['exclude-category']??[]).flatMap(v=>v.split(',')).map(v=>v.trim().toLowerCase()).filter(Boolean))];
if([...cards,...excludedCards].some(v=>!/^\d{4}$/.test(v)))throw Error('Cards must be four digits');
const cardFilter=cards.length>0||excludedCards.length>0;
const allowUnverifiedCard=!!values['allow-unverified-card'];
const ordersListPath=values['orders-list']?.trim()||'';
const listOnly=!!values['list-only'];
if(listOnly&&ordersListPath)throw Error('Use either --list-only or --orders-list, not both');
const verbose=!!values.verbose;
type ListedOrder={id:string,date:string,total:string,items:string[]};
type LogLevel='info'|'ok'|'skip'|'warn'|'error';
const color=stdout.isTTY;
const ansi={reset:'\x1b[0m',dim:'\x1b[2m',cyan:'\x1b[36m',green:'\x1b[32m',yellow:'\x1b[33m',red:'\x1b[31m',magenta:'\x1b[35m'} as const;
const levelStyle:Record<LogLevel,{label:string;paint:string}>={
 info:{label:'INFO',paint:ansi.cyan},
 ok:{label:'OK',paint:ansi.green},
 skip:{label:'SKIP',paint:ansi.yellow},
 warn:{label:'WARN',paint:ansi.magenta},
 error:{label:'ERR',paint:ansi.red},
};
const paint=(code:string,s:string)=>color?`${code}${s}${ansi.reset}`:s;
const log=(level:LogLevel,msg:string,...rest:unknown[])=>{
 if(!verbose && level!=='warn' && level!=='error')return;
 const {label,paint:fg}=levelStyle[level];
 const ts=`[${new Date().toISOString()}]`;
 const prefix=`${paint(ansi.dim,ts)} ${paint(fg,label.padEnd(4))} ${paint(ansi.dim,'export')}`;
 console.log(`${prefix} ${paint(fg,msg)}`,...rest);
};
const short=(s:string,n=60)=>s.length<=n?s:s.slice(0,n-1)+'…';
const tally=(xs:string[])=>Object.entries(xs.reduce<Record<string,number>>((a,x)=>{a[x]=(a[x]??0)+1;return a;},{})).map(([k,v])=>`${k}:${v}`).join(', ')||'(none)';
log('info',`range ${from} → ${to}`);
log('info',`filters cards=${cards.length?cards.join(','):'(any)'} exclude-card=${excludedCards.length?excludedCards.join(','):'(none)'} allow-unverified-card=${allowUnverifiedCard} categories=${categories.length?categories.join(','):'(any)'} exclude-category=${excludedCategories.length?excludedCategories.join(','):'(none)'}`);
if(ordersListPath)log('info',`resuming details from orders list ${ordersListPath}`);
if(listOnly)log('info','list-only: will write orders list and skip detail pass');
const base='https://www.amazon.com';
const context=await chromium.launchPersistentContext('.amazon-profile',{headless:false,locale:'en-US'});
const page=context.pages()[0] ?? await context.newPage();
const orders=new Map<string,ListedOrder>();
const warnings:string[]=[];
const matched:Order[]=[];
const stats={listed:0,inRange:0,outOfRange:0,unparsed:0,cardUnverified:0,cardMismatch:0,cardExcluded:0,categoryMiss:0,kept:0};
await mkdir('output',{recursive:true,mode:0o700});
const stamp=new Date().toISOString().replaceAll(':','-').replace(/\.\d{3}Z$/,'Z');
let writtenListPath='';
const delay=()=>new Promise(r=>setTimeout(r,1500));
const CAPTCHA_SECONDS=120;
const ORDER_ID_RE=/\b\d{3}-\d{7}-\d{7}\b/;
async function writeOrdersList(){
 const listOrders=[...orders.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
 const path=`output/orders-list-${from}-${to}-${stamp}.json`;
 const payload={schemaVersion:1,kind:'orders-list' as const,from,to,listedAt:new Date().toISOString(),orderCount:listOrders.length,orders:listOrders,warnings:warnings.filter(w=>w.startsWith('Unparsed'))};
 await writeFile(path,JSON.stringify(payload,null,2)+'\n',{mode:0o600});
 writtenListPath=path;
 log('ok',`wrote orders list ${path} (${listOrders.length} orders)`);
 return path;
}
async function loadOrdersList(path:string){
 const raw=JSON.parse(await readFile(path,'utf8')) as {kind?:string,from?:string,to?:string,orders?:ListedOrder[]};
 if(raw.kind&&raw.kind!=='orders-list')throw Error(`${path}: expected kind "orders-list", got ${JSON.stringify(raw.kind)}`);
 if(!Array.isArray(raw.orders))throw Error(`${path}: missing orders array`);
 if((raw.from&&raw.from!==from)||(raw.to&&raw.to!==to))log('warn',`orders list range ${raw.from??'?'}→${raw.to??'?'} differs from CLI ${from}→${to}; applying CLI date filter`);
 let loaded=0,skipped=0;
 for(const o of raw.orders){
  if(!o||typeof o.id!=='string'||typeof o.date!=='string'||!ORDER_ID_RE.test(o.id)||!/^\d{4}-\d{2}-\d{2}$/.test(o.date)){skipped++;continue;}
  if(o.date<from||o.date>to){skipped++;continue;}
  orders.set(o.id,{id:o.id,date:o.date,total:typeof o.total==='string'?o.total:'',items:Array.isArray(o.items)?o.items.filter(x=>typeof x==='string'):[]});
  loaded++;
 }
 stats.listed+=loaded;stats.inRange+=loaded;
 log('info',`loaded ${loaded} orders from ${path}${skipped?` (${skipped} skipped)`:''}`);
 if(!loaded)throw Error(`${path}: no in-range orders to process`);
}
// Only hard captcha / MFA widgets — NOT form[name=signIn], which Amazon keeps in the
// logged-in chrome (nav flyout) and caused false pauses on a normal Your Orders page.
const challengeSelectors=[
 'form[action*="validateCaptcha"]',
 'form[action$="validateCaptcha"]',
 'form.cvf-widget-form-captcha',
 'form:has(input#captchacharacters)',
 '#captchacharacters',
 'input#captchacharacters',
 'input[name="cvf_captcha_input"]',
 'img[src*="/captcha/"]',
 '#auth-mfa-form',
 'iframe[src*="captcha" i]',
 'iframe[src*="Challenge" i]',
 '#aacb-captcha-header',
].join(', ');
async function pageText(p:Page){try{return await p.locator('body').innerText({timeout:3000});}catch{return '';}}
async function hasOrdersContent(t:string){return ORDER_ID_RE.test(t)&&/order\s*placed/i.test(t);}
async function visibleChallenge(p:Page){
 if(await p.locator(challengeSelectors).filter({visible:true}).count())return true;
 // Sign-in / claim only counts when the auth form itself is the visible page content.
 const signIn=p.locator('form[name="signIn"], #ap_login_form, #authportal-main-section').filter({visible:true});
 if(await signIn.count())return true;
 return false;
}
async function challenged(p:Page){
 const url=p.url();
 if(/\/ap\/(signin|challenge|mfa)|\/errors\/validateCaptcha|\/ax\/claim|\/apd\/verify|\/account-verify/i.test(url))return true;
 if(/[?&]captcha=|\/errors\/validateCaptcha/i.test(url))return true;
 const t=await pageText(p);
 // Real order rows win: Amazon leaves sign-in markup in the DOM while logged in.
 if(await hasOrdersContent(t))return false;
 if(/no orders|haven.t placed any orders/i.test(t)&&/your orders/i.test(t))return false;
 if(await visibleChallenge(p))return true;
 try{
  const title=await p.title();
  if(/robot check|authentication required/i.test(title))return true;
  if(/sign[\s-]?in/i.test(title)&&!/your orders/i.test(title))return true;
 }catch{/* ignore */}
 return /sorry,\s*we just need to make sure you.?re not a robot|enter the characters you see (?:below|in this image)|type the characters you see|solve this puzzle|confirm (?:that )?you.?re (?:not a robot|human)|automated access to amazon data/i.test(t);
}
/** Pause until ready() is true, Enter is pressed, or the timer expires. Throws if still challenged. */
async function pauseForChallenge(reason:string,ready?:()=>Promise<boolean>){
 log('warn',`${reason} — solve any CAPTCHA/sign-in in Chromium (${CAPTCHA_SECONDS}s, or press Enter when done)`);
 try{log('warn',`page url=${page.url()} title=${await page.title()}`);}catch{/* ignore */}
 const rl=createInterface({input:stdin,output:stdout});
 let proceed=false;
 const onEnter=rl.question('').then(()=>{proceed=true;});
 const isReady=async()=>{
  if(ready){try{if(await ready())return true;}catch{/* ignore */}}
  return !(await challenged(page));
 };
 try{
  for(let left=CAPTCHA_SECONDS;left>0;left--){
   if(await isReady()){log('ok','challenge cleared / page ready');return;}
   if(proceed){log('ok','continuing after manual confirm');return;}
   if(left===CAPTCHA_SECONDS||left%10===0||left<=5)log('warn',`waiting for captcha… ${left}s left`);
   await Promise.race([new Promise<void>(r=>setTimeout(r,1000)),onEnter]);
  }
  if(await isReady()){log('ok','challenge cleared / page ready');return;}
  if(proceed){log('ok','continuing after manual confirm');return;}
  if(await challenged(page))throw Error('Authentication or CAPTCHA not cleared in time. Solve it in the browser and rerun (use --login if the session expired).');
  log('ok','continuing after captcha wait');
 }finally{rl.close();}
}
async function guard(p:Page){if(await challenged(p))await pauseForChallenge('CAPTCHA/auth challenge detected');}
async function go(url:string){
 const u=new URL(url,base);if(u.origin!==base)throw Error('Unexpected navigation origin');
 log('info',`goto ${u.pathname}${u.search}`);
 const response=await page.goto(u.href,{waitUntil:'domcontentloaded'});
 if(response && response.status()>=400)throw Error(`HTTP ${response.status()}`);
 await delay();
 await guard(page);
 if(await challenged(page)){await pauseForChallenge('Challenge still present after navigation');await delay();}
}
/** True when the orders list shows real order rows or a genuine empty state — not captcha chrome. */
async function ordersListReady(p:Page){
 const t=await pageText(p);
 if(await hasOrdersContent(t))return true;
 if(/no orders|haven.t placed any orders/i.test(t))return true;
 // Only then treat captcha/sign-in as blocking.
 return false;
}
/** Load a page and recover if Amazon interstitials/CAPTCHAs appear mid-flow. */
async function goReady(url:string,ok:(p:Page)=>Promise<boolean>,label:string,attempts=5){
 for(let i=1;i<=attempts;i++){
  await go(url);
  if(await ok(page))return;
  const blocked=await challenged(page);
  const why=blocked?`CAPTCHA/auth while loading ${label}`:`Unexpected page while loading ${label}`;
  log('warn',`${why} (attempt ${i}/${attempts})`);
  await pauseForChallenge(why,async()=>ok(page));
  if(await ok(page))return;
  // Reload after the pause in case solving the captcha left us on an interstitial.
 }
 throw Error(`Failed to load ${label} after ${attempts} attempts (possible CAPTCHA or session issue)`);
}
function normalize(s:string){const m=s.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})\b/i);if(!m)return '';const d=new Date(`${m[1]} ${m[2]}, ${m[3]} UTC`);return Number.isFinite(+d)?d.toISOString().slice(0,10):'';}
try {
 if(values.login){log('info','login pause — complete sign-in in Chromium, then press Enter');await page.goto(base+'/your-orders/orders');const rl=createInterface({input:stdin,output:stdout});try{await rl.question('Log in manually in Chromium, open Your Orders, then press Enter here. ');}finally{rl.close();}await guard(page);log('ok','login confirmed');}
 if(ordersListPath){
  await loadOrdersList(ordersListPath);
  writtenListPath=ordersListPath;
 }else{
  for(let year=Number(to.slice(0,4));year>=Number(from.slice(0,4));year--){
   let url=base+'/your-orders/orders?timeFilter=year-'+year;const visited=new Set<string>();
   let previousDate: string | undefined;
   let chronological = true;
   let pageNum=0;
   log('info',`listing year ${year}`);
   while(url){if(visited.has(url))throw Error('Pagination loop detected');visited.add(url);pageNum++;
    await goReady(url,ordersListReady,`orders list ${year} page ${pageNum}`);
    const bodyAfter=await pageText(page);
    if(/no orders|haven.t placed any orders/i.test(bodyAfter)&&!ORDER_ID_RE.test(bodyAfter)){log('info',`year ${year} page ${pageNum}: no orders`);break;}
    const orderCards=await page.locator('.order-card, .js-order-card, .order-card-container').evaluateAll(nodes=>nodes.filter(n=>!nodes.some(other=>other!==n&&n.contains(other))).map(n=>({text:(n as HTMLElement).innerText,items:Array.from(n.querySelectorAll('a[href*="/dp/"],a[href*="/gp/product/"]')).map(a=>(a as HTMLElement).innerText.trim()).filter(Boolean)})));
    const parsedCards=orderCards.filter(c=>ORDER_ID_RE.test(c.text)&&/ORDER PLACED/i.test(c.text));
    if(!parsedCards.length){
     if(await challenged(page)||!ORDER_ID_RE.test(bodyAfter)){
      log('warn',`orders list ${year} page ${pageNum}: no parseable orders (possible CAPTCHA) — pausing`);
      await pauseForChallenge(`No parseable orders on list ${year} page ${pageNum}`,()=>ordersListReady(page));
      visited.delete(url);pageNum--;
      continue;
     }
     throw Error('No order cards found; inspect current Amazon markup.');
    }
    const pageDates: string[] = [];
    let pageInRange=0, pageOut=0;
    for(const c of orderCards){stats.listed++;const id=c.text.match(/\b\d{3}-\d{7}-\d{7}\b/)?.[0];const d=normalize(c.text.match(/ORDER PLACED\s*([^\n]+)/i)?.[1]??'');if(d){pageDates.push(d);if(previousDate && d>previousDate)chronological=false;previousDate=d;}else{chronological=false;}if(!id||!d){stats.unparsed++;warnings.push(`Unparsed card on ${url}: ${id??'unknown ID'}`);log('skip',`skip unparsed card id=${id??'?'} date=${d||'?'}`);continue;}if(d<from||d>to){stats.outOfRange++;pageOut++;continue;}stats.inRange++;pageInRange++;const total=c.text.match(/(?:^|\n)TOTAL\s*([^\n]+)/i)?.[1]?.trim()??'';orders.set(id,{id,date:d,total,items:[...new Set(c.items)]});}
    log('info',`year ${year} page ${pageNum}: ${orderCards.length} cards, ${pageInRange} in range, ${pageOut} outside ${from}…${to} (collected ${orders.size})`);
    await writeOrdersList();
    // Process the entire boundary page before stopping. Never stop at --to:
    // newer orders must be skipped to reach the requested interval.
    if(chronological && pageDates.length===orderCards.length && pageDates.some(d=>d<from)){
     log('info',`reached lower date boundary (${from}); stopping pagination for ${year}`);
     break;
    }
    const next=page.locator('li.a-last:not(.a-disabled) a, a[aria-label="Next page"]').first();const href=await next.count()?await next.getAttribute('href'):null;url=href?new URL(href,base).href:'';
    if(!url)log('info',`year ${year}: no next page`);
   }
  }
  if(!writtenListPath)await writeOrdersList();
 }
 if(listOnly){
  log('ok',`list-only complete — ${orders.size} orders in ${writtenListPath||'(none)'}; skipping details`);
 }else{
 log('info',`detail pass: ${orders.size} orders in range (${stats.listed} listed, ${stats.outOfRange} out of range, ${stats.unparsed} unparsed)`);
 let index=0;
 for(const order of orders.values()){
  index++;
  log('info',`detail ${index}/${orders.size} ${order.id} (${order.date})`);
  const detailUrl=base+'/gp/your-account/order-details?orderID='+encodeURIComponent(order.id);
  try{
   await goReady(detailUrl,async(p)=>{
    if(await challenged(p))return false;
    const body=await pageText(p);
    return body.includes(order.id)&&!/enter the characters you see|not a robot/i.test(body);
   },`order ${order.id}`);
  }catch(e){warnings.push(`${order.id}: ${e}`);log('warn',`  skip: could not load details (${e})`);continue;}
  const main=page.locator('#orderDetails, #order-details, main, #a-page').first();
  const text=await main.innerText();if(!text.includes(order.id)){warnings.push(`${order.id}: Order ID not found in details`);log('warn',`  skip: order id missing from details`);continue;}
  // Card last-four often appears before the "Payment method" label (and "View related
  // transactions" immediately after it), so scan the whole detail text + a11y attrs.
  // Keep evaluate callbacks free of nested functions — tsx injects __name which breaks in-page eval.
  const a11y=await main.evaluate(root=>Array.from(root.querySelectorAll('[aria-label], img[alt], [title]')).flatMap(el=>[el.getAttribute('aria-label'),el.getAttribute('alt'),el.getAttribute('title')]));
  const paymentMethods=[...new Set(Array.from([text,...a11y.filter(Boolean)].join('\n').matchAll(/(?:ending in|ends in|last\s*(?:4|four)\s*digits?|(?:[\*•●⋅x]{2,}[-\s]*)+)[:\s]*([0-9]{4})\b/gi),m=>m[1]))];
  log('info',`  payments=[${paymentMethods.join(',')||'(none)'}]`);
  if(cardFilter&&!paymentMethods.length){
   stats.cardUnverified++;
   if(allowUnverifiedCard){warnings.push(`${order.id}: card not verified; kept (--allow-unverified-card)`);log('warn',`  card not verified — keeping order`);}
   else{warnings.push(`${order.id}: card not verified; excluded`);log('skip',`  skip: card not verified`);continue;}
  }else{
   if(cards.length&&!cards.some(c=>paymentMethods.includes(c))){stats.cardMismatch++;log('skip',`  skip: card mismatch (want ${cards.join(',')})`);continue;}
   if(excludedCards.length&&paymentMethods.some(c=>excludedCards.includes(c))){stats.cardExcluded++;log('skip',`  skip: excluded card (have ${paymentMethods.join(',')}; exclude ${excludedCards.join(',')})`);continue;}
  }
  // Prefer the order-details pane; #a-page pulls in recommendations / buy-again noise.
  const itemRoot=page.locator('#orderDetails, #orderDetailsContent, #order-details, [data-component="orderDetails"]').first();
  const itemScope=(await itemRoot.count())?itemRoot:main;
  const items:Item[]=await itemScope.evaluate(root=>{
   const junk=/^(?:\$|-\d+%|list\s*:|typical\s*:|was\s*:|save\s*:|see all|sponsored)/i;
   const noise='#rhf, #recs_feature_div, #similarities_feature_div, .a-carousel-container, [data-cel-widget*="recs"], #marketplaceVendorInformation, #buybox';
   const scope=root.querySelector('#od-items, #orderDetails, .order-details, [data-component="orderDetails"]')||root;
   const links=Array.from(scope.querySelectorAll('a[href*="/dp/"],a[href*="/gp/product/"]')) as HTMLAnchorElement[];
   const seenRow=new Set<Element>();const seenAsin=new Set<string>();const result:Item[]=[];
   for(const link of links){
    if(link.closest(noise))continue;
    const name=link.innerText.replace(/\s+/g,' ').trim();
    if(!name||name.length<8||junk.test(name)||/\$[\d,]+\.\d{2}/.test(name))continue;
    const asin=(link.href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i)||[])[1]||null;
    if(asin&&seenAsin.has(asin))continue;
    const row:Element|null=link.closest('.a-fixed-left-grid, .item-view, [data-component="item"], .order-item, .yo-item-row, [data-component-type="order-item"]');
    if(!row)continue;
    if(seenRow.has(row))continue;seenRow.add(row);
    const rowEl=row as HTMLElement;
    let prices:number[]=[];
    for(const el of row.querySelectorAll('.a-price .a-offscreen, .a-color-price')){
     for(const m of (el.textContent||'').matchAll(/\$\s*([\d,]+\.\d{2})/g))prices.push(Math.round(Number(m[1].replaceAll(',',''))*100));
    }
    if(!prices.length){
     for(const m of (rowEl.innerText||'').matchAll(/\$\s*([\d,]+\.\d{2})/g))prices.push(Math.round(Number(m[1].replaceAll(',',''))*100));
    }
    prices=prices.filter(p=>p>0);
    const unitPrice=prices.length?prices[prices.length-1]:null;
    const q=(rowEl.innerText||'').match(/(?:Quantity|Qty)\s*:?\s*(\d+)/i);const quantity=q?Number(q[1]):null;
    if(asin)seenAsin.add(asin);
    // Avoid matching Amazon's generic "Return or replace items" affordance.
    const refunded=/\b(?:refunded|refund total|return(?:ed)? complete[d]?|item returned|return requested)\b/i.test(rowEl.innerText||'');
    result.push({name,asin,quantity,unitPrice,price:unitPrice!==null&&quantity!==null?unitPrice*quantity:null,category:'unknown',refunded,estimatedTax:null,estimatedTotal:null});
   }return result;
  });
  if(!items.length){warnings.push(`${order.id}: no item rows parsed`);log('warn',`  warn: no item rows parsed`);}
  for(const i of items)i.category=category(i.name);
  // Amazon omits Quantity for single-unit lines; treat missing qty as 1 when a unit price exists.
  for(const i of items){
   if(i.unitPrice!==null&&i.quantity===null)i.quantity=1;
   if(i.unitPrice!==null&&i.quantity!==null)i.price=i.unitPrice*i.quantity;
  }
  for(const i of items)log('info',`  item [${i.category}] ${i.asin??'?'} ${short(i.name)} qty=${i.quantity??'?'} unit=${i.unitPrice??'?'}c${i.refunded?' refunded':''}`);
  const subtotal=field(text,'Item\\(s\\) Subtotal|Items Subtotal|Item Subtotal');
  const taxes=field(text,'Estimated tax to be collected|Estimated tax|Tax|Sales tax');
  // Reconcile with order subtotal when needed.
  if(subtotal!==null&&items.length){
   if(items.length===1&&items[0].price!==subtotal){
    const i=items[0];i.quantity??=1;i.unitPrice=subtotal/i.quantity;i.price=subtotal;
    log('info',`  aligned single-item line to subtotal ${subtotal}c (qty=${i.quantity})`);
   }else if(items.every(i=>i.unitPrice!==null)&&sum(items.map(i=>i.unitPrice!*(i.quantity??1)))===subtotal){
    for(const i of items){i.quantity??=1;i.price=i.unitPrice!*i.quantity;}
    log('info',`  prices reconcile to subtotal ${subtotal}c`);
   }else if(items.filter(i=>i.price!==null).length===1){
    const priced=items.find(i=>i.price!==null)!;
    const others=sum(items.filter(i=>i!==priced).map(i=>i.price));
    if(others===null&&priced.price!==subtotal){/* leave as-is */}
    else if(others!==null){const rest=subtotal-others;if(rest>0){priced.price=rest;priced.quantity??=1;priced.unitPrice=rest/(priced.quantity);log('info',`  adjusted sole unresolved line to ${rest}c`);}}
   }
  }
  allocateTax(items,taxes,subtotal);
  // If full-order tax allocation failed but matching lines alone reconcile to the subtotal, allocate on that subset.
  const matchingItems=items.filter(i=>(!categories.length||categories.includes(i.category))&&!excludedCategories.includes(i.category));
  if(matchingItems.some(i=>i.estimatedTotal===null)&&subtotal!==null&&taxes!==null&&matchingItems.every(i=>i.price!==null)&&sum(matchingItems.map(i=>i.price))===subtotal){
   allocateTax(matchingItems,taxes,subtotal);
   log('info',`  allocated tax onto matching items only`);
  }
  // Last resort for matchingItemsTotal: known line prices without tax.
  for(const i of matchingItems){if(i.estimatedTotal===null&&i.price!==null)i.estimatedTotal=i.price+(i.estimatedTax??0);}
  log('info',`  categories={${tally(items.map(i=>i.category))}} matching=${matchingItems.length}/${items.length}`);
  if((categories.length||excludedCategories.length)&&!matchingItems.length){stats.categoryMiss++;log('skip',`  skip: no items match category filters`);continue;}
  if(items.some(i=>i.price===null||i.estimatedTax===null)){warnings.push(`${order.id}: item price or tax allocation unresolved`);log('warn',`  warn: price/tax unresolved (subtotal=${subtotal??'null'}c taxes=${taxes??'null'}c categories={${tally(items.map(i=>i.category))}})`);}
  const total=field(text,'Grand Total|Order Total')??money(order.total);
  if(total===null)warnings.push(`${order.id}: order total missing`);
  const refunds=refundTotal(text);
  const netTotal=total===null?null:Math.max(0,total-refunds);
  if(refunds)log('info',`  refunds=${refunds}c netTotal=${netTotal??'null'}c`);
  // Net matching spend: drop refunded lines; fully refunded orders → 0; otherwise scale if only order-level refund is known.
  let matchingItemsTotal:number|null;
  if(total!==null&&refunds>=total&&total>0){
   matchingItemsTotal=0;
   log('info',`  fully refunded; matchingItemsTotal=0`);
  }else{
   const active=matchingItems.filter(i=>!i.refunded);
   matchingItemsTotal=sum(active.map(i=>i.estimatedTotal));
   if(refunds>0&&total!==null&&total>0&&matchingItemsTotal!==null&&matchingItems.every(i=>!i.refunded)){
    matchingItemsTotal=Math.round(matchingItemsTotal*(total-refunds)/total);
    warnings.push(`${order.id}: partial refund $${(refunds/100).toFixed(2)} applied proportionally to matchingItemsTotal`);
    log('warn',`  warn: proportional refund applied to matchingItemsTotal`);
   }
  }
  stats.kept++;
  log('ok',`  keep total=${total??'null'}c net=${netTotal??'null'}c matchingTotal=${matchingItemsTotal??'null'}c`);
  matched.push({id:order.id,date:order.date,total,refunds,netTotal,subtotal,taxes,shipping:field(text,'Shipping & Handling|Shipping and Handling|Shipping'),discounts:field(text,'Total discounts|Promotion Applied|Discount'),paymentMethods,matchingItems,items,matchingItemsTotal});
 }
 }
} catch(e){warnings.push(String(e));process.exitCode=1;log('error',`fatal: ${e}`);} finally {
 if(!writtenListPath&&orders.size){try{await writeOrdersList();}catch(e){log('error',`failed to write orders list: ${e}`);}}
 const out=`output/orders-${from}-${to}-${stamp}.json`;
 if(!listOnly){
  const payload={schemaVersion:3,currency:'USD',stats:{from,to,orderCount:matched.length,totalSpend:dollars(sum(matched.map(o=>o.netTotal))),refunds:dollars(sum(matched.map(o=>o.refunds))),matchingItemsTotal:dollars(sum(matched.map(o=>o.matchingItemsTotal)))},filters:{cards,excludedCards,categories,excludedCategories},ordersList:writtenListPath||undefined,complete:warnings.length===0,warnings,orders:matched.sort((a,b)=>a.date.localeCompare(b.date)).map(serialize)};
  await writeFile(out,JSON.stringify(payload)+'\n',{mode:0o600});
  log('info',`summary listed=${stats.listed} inRange=${stats.inRange} outOfRange=${stats.outOfRange} unparsed=${stats.unparsed} cardUnverified=${stats.cardUnverified} cardMismatch=${stats.cardMismatch} cardExcluded=${stats.cardExcluded} categoryMiss=${stats.categoryMiss} kept=${stats.kept}`);
  log(warnings.length?'warn':'ok',`Wrote ${out}. Exported ${matched.length} orders. Warnings: ${warnings.length}`,warnings);
  if(writtenListPath)log('info',`orders list: ${writtenListPath}`);
 }else{
  log('info',`summary listed=${stats.listed} inRange=${stats.inRange} outOfRange=${stats.outOfRange} unparsed=${stats.unparsed}`);
  log(warnings.length?'warn':'ok',`List-only wrote ${writtenListPath||'(none)'}. Warnings: ${warnings.length}`,warnings);
 }
 if(warnings.length)process.exitCode=1;await context.close();
}
