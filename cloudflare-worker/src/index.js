/** NutriPulse API Worker: CORS proxy for Open Food Facts, TheMealDB and optional USDA. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "86400",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      ...CORS,
    },
  });
}

function nutrient(food, id) {
  const item = (food.foodNutrients || []).find(
    x => Number(x.nutrient?.id || x.nutrientId) === id
  );
  const value = item?.amount ?? item?.value;
  return value !== undefined && value !== null && Number.isFinite(Number(value))
    ? Number(value)
    : null;
}


const USDA_DEMO_KEY = "DEMO_KEY";
const ingredientCache = new Map();

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function cleanIngredientName(value) {
  return String(value || "").replace(/\([^)]*\)/g, " ").replace(/\b(to taste|optional|freshly|chopped|diced|minced|sliced|grated|large|small|medium|ripe|peeled|boneless|skinless)\b/gi, " ").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim();
}
function usdaSearchTerm(ingredient) {
  const n=String(ingredient||"").toLowerCase();
  if (/\bflour\b/.test(n)) return "wheat flour all purpose";
  if (/sunflower oil/.test(n)) return "sunflower oil";
  if (/\b(oil|olive oil)\b/.test(n)) return n;
  if (/\beggs?\b/.test(n)) return "egg whole raw fresh";
  if (/\bmilk\b/.test(n)) return "whole cow milk";
  if (/\bsugar\b/.test(n)) return "granulated sugar";
  return cleanIngredientName(ingredient);
}
function parseAmount(text) {
  const s = String(text || "").toLowerCase().replace(/½/g,"1/2").replace(/¼/g,"1/4").replace(/¾/g,"3/4").replace(/⅓/g,"1/3").replace(/⅔/g,"2/3");
  const m = s.match(/(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)/);
  if (!m) return null;
  const raw=m[1].replace(",",".").trim();
  if (raw.includes(" ")) { const [a,b]=raw.split(/\s+/); const [n,d]=b.split("/").map(Number); return Number(a)+n/d; }
  if (raw.includes("/")) { const [n,d]=raw.split("/").map(Number); return d ? n/d : null; }
  return Number(raw);
}
function measureToGrams(measure, ingredient) {
  const s=String(measure||"").toLowerCase().replace(/½/g,"1/2").replace(/¼/g,"1/4").replace(/¾/g,"3/4").replace(/⅓/g,"1/3").replace(/⅔/g,"2/3").trim();
  const amount=parseAmount(s);
  if (!amount || !Number.isFinite(amount)) return null;
  const unit=s.replace(/^\s*\d+\s+\d+\/\d+|^\s*\d+\/\d+|^\s*\d+(?:[.,]\d+)?/,"").trim();
  if (/\b(kg|kilograms?)\b/.test(unit)) return amount*1000;
  if (/\b(g|gram|grams)\b/.test(unit)) return amount;
  if (/\b(oz|ounce|ounces)\b/.test(unit)) return amount*28.3495;
  if (/\b(lb|lbs|pound|pounds)\b/.test(unit)) return amount*453.592;
  if (/\b(ml|milliliters?)\b/.test(unit)) return amount;
  if (/\b(l|liter|litre|liters|litres)\b/.test(unit)) return amount*1000;
  const name=String(ingredient||"").toLowerCase();
  if (/\beggs?\b/.test(name) && /\b(large|medium|small)?\s*$/.test(unit)) return amount*(/small/.test(unit)?38:/medium/.test(unit)?44:50);
  if (/\b(tbls?|tbs|tbsp|tablespoons?)\b/.test(unit)) return amount*15*(/oil/.test(name)?0.92:1);
  if (/\b(tsps?|tsp|teaspoons?)\b/.test(unit)) return amount*5*(/oil/.test(name)?0.92:1);
  const each={
    "egg":50,"eggs":50,"large egg":50,"onion":110,"red onion":110,"garlic clove":3,"clove garlic":3,
    "tomato":120,"potato":150,"banana":118,"lemon":58,"lime":45,"carrot":61,"bell pepper":120,
    "chicken breast":174,"chicken breasts":174,"apple":182,"avocado":150
  };
  if (/\b(clove|cloves)\b/.test(unit) && /garlic/.test(name)) return amount*3;
  if (/\b(egg|eggs)\b/.test(unit)) return amount*50;
  if (/\b(onion)\b/.test(unit)) return amount*110;
  if (/\b(tomato|tomatoes)\b/.test(unit)) return amount*120;
  if (/\b(pieces?|whole)\b/.test(unit)) {
    const key=Object.keys(each).find(k=>name.includes(k));
    return key?amount*each[key]:null;
  }
  const volume= /\b(cups?|cup|tbsp|tablespoons?|tsp|teaspoons?|fluid ounces?|fl oz)\b/.test(unit);
  if (volume) {
    const ml = /\b(cup|cups)\b/.test(unit) ? 240*amount :
      /\b(tbsp|tablespoons?)\b/.test(unit) ? 15*amount :
      /\b(tsp|teaspoons?)\b/.test(unit) ? 5*amount : 30*amount;
    const density = /flour/.test(name) ? 0.53 : /sugar/.test(name) ? 0.85 :
      /rice/.test(name) ? 0.8 : /oats/.test(name) ? 0.4 : /oil/.test(name) ? 0.92 :
      /milk|water|stock|broth/.test(name) ? 1 : /honey/.test(name) ? 1.42 :
      /butter/.test(name) ? 0.91 : /yogurt/.test(name) ? 1.03 : null;
    return density===null?null:ml*density;
  }
  return null;
}
async function searchUSDA(query, apiKey) {
  const key=apiKey || USDA_DEMO_KEY;
  const cacheKey=String(query).toLowerCase();
  const cached=ingredientCache.get(cacheKey);
  if(cached && Date.now()-cached.at<86400000) return cached.food;
  const response=await fetch("https://api.nal.usda.gov/fdc/v1/foods/search?api_key="+encodeURIComponent(key),{
    method:"POST",headers:{Accept:"application/json","Content-Type":"application/json"},
    body:JSON.stringify({query,pageSize:8,dataType:["Foundation","SR Legacy","Branded"]})
  });
  if(!response.ok) throw new Error("USDA HTTP "+response.status);
  const data=await response.json();
  const foods=(data.foods||[]).filter(x=>nutrient(x,1008)!==null);
  const words=cacheKey.replace(/[^a-z0-9 ]/gi," ").split(/\s+/).filter(w=>w.length>2);
  const score=food=>{
    const d=String(food.description||"").toLowerCase();
    let points=0;
    for(const word of words) if(d.includes(word)) points+=5;
    if(/all-purpose|all purpose/.test(cacheKey)&&/all-purpose|all purpose/.test(d)) points+=18;
    if(/wheat/.test(cacheKey)&&/wheat/.test(d)) points+=10;
    if(/sunflower/.test(cacheKey)&&/sunflower/.test(d)) points+=18;
    if(/egg/.test(cacheKey)&&/egg/.test(d)) points+=12;
    if(/milk/.test(cacheKey)){
      if(/milk/.test(d)) points+=12;
      if(/whole/.test(d)) points+=16;
      if(/cow/.test(d)) points+=5;
      if(/cheese|ricotta|yogurt|cream|powder|condensed|evaporated/.test(d)) points-=35;
      if(/beverage, soymilk|almond milk|coconut milk/.test(d)) points-=20;
    }
    if(/egg/.test(cacheKey)){
      if(/whole/.test(d)) points+=8;
      if(/raw/.test(d)) points+=6;
      if(/frozen|powder|substitute/.test(d)) points-=18;
    }
    if(food.dataType==="Foundation") points+=3;
    else if(food.dataType==="SR Legacy") points+=2;
    else points-=2;
    if(food.brandOwner) points-=2;
    return points;
  };
  foods.sort((a,b)=>score(b)-score(a));
  const food=foods[0]||null;
  ingredientCache.set(cacheKey,{at:Date.now(),food});
  return food;
}
function foodNutrients(food) {
  return {kcal:nutrient(food,1008),protein:nutrient(food,1003),carbs:nutrient(food,1005),fat:nutrient(food,1004),fiber:nutrient(food,1079),sugar:nutrient(food,2000),sodium:nutrient(food,1093)};
}
async function calculateMealNutrition(meal, apiKey) {
  const ingredients=[];
  for(let i=1;i<=20;i++){
    const name=String(meal["strIngredient"+i]||"").trim();
    const measure=String(meal["strMeasure"+i]||"").trim();
    if(name) ingredients.push({name,measure,grams:measureToGrams(measure,name)});
  }
  const queue=ingredients.slice();
  const results=[];
  async function runner(){
    while(queue.length){
      const item=queue.shift();
      const query=usdaSearchTerm(item.name);
      if(!query || !item.grams){results.push({...item,matched:false,reason:"Množství nelze bezpečně převést na gramy."});continue;}
      try{
        const food=await searchUSDA(query,apiKey);
        if(!food){results.push({...item,matched:false,reason:"Potravina nebyla nalezena v databázi USDA."});continue;}
        results.push({...item,matched:true,matchedFood:food.description,nutrients:foodNutrients(food)});
      }catch(error){results.push({...item,matched:false,reason:String(error.message||error)});}
    }
  }
  await Promise.all([runner(),runner(),runner()]);
  const matched=results.filter(x=>x.matched&&x.grams>0);
  const totalGrams=matched.reduce((a,x)=>a+x.grams,0);
  const keys=["kcal","protein","carbs","fat","fiber","sugar","sodium"];
  const totals={};
  for(const key of keys){
    const known=matched.filter(x=>x.nutrients[key]!==null);
    totals[key]=known.length
      ? known.reduce((a,x)=>a+x.grams*x.nutrients[key]/100,0) : null;
  }
  const complete=matched.length===ingredients.length;
  const per100g={};
  for(const key of keys) per100g[key]=totalGrams>0&&totals[key]!==null?totals[key]/totalGrams*100:null;
  return {
    status:complete?"complete":matched.length?"partial":"unavailable",
    matchedIngredients:matched.length,totalIngredients:ingredients.length,totalGrams,
    totals,per100g, salt:totals.sodium===null?null:totals.sodium*2.5/1000,
    saltPer100g:per100g.sodium===null?null:per100g.sodium*2.5/1000,
    ingredients:results,
    note:complete?"Kompletní orientační výpočet podle zadaných množství. Není to laboratorní analýza hotového pokrmu.":"Částečný výpočet: nezadaná množství (např. 'to serve') nejsou započítána. Hodnoty na 100 g jsou přepočteny pouze z rozpoznaných surovin; jednotlivé živiny bez údajů USDA jsou označeny jako nedostupné."
  };
}


function decodeHtml(value){
  return String(value||"").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
}
function htmlText(value){
  return decodeHtml(String(value||"").replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/\s+/g," ")).trim();
}
function parseTopreceptyNutrition(html){
  const at=html.search(/Nutriční hodnoty/i);
  if(at<0)return null;
  const endMatch=html.slice(at).search(/Postup přípravy|Poznámka autora|Komentáře/i);
  const section=htmlText(html.slice(at, endMatch>0?at+endMatch:at+12000));
  const value=(label)=>{const re=new RegExp(label+"\\s*([0-9][0-9 \\u00a0]*(?:[,.][0-9]+)?)\\s*(kcal|g|mg)?","i");const m=section.match(re);return m?Number(m[1].replace(/[ \\u00a0]/g,"").replace(",",".")):null;};
  const energy=section.match(/Energie\s+[0-9 \u00a0]+kJ\s*\/\s*([0-9 \u00a0]+)\s*kcal/i);
  const result={kcal:energy?Number(energy[1].replace(/[ \u00a0]/g,"")):null,protein:value("Bílkoviny"),fat:value("Tuky"),fiber:value("Vláknina"),cholesterol:value("Cholesterol"),sodium:value("Sodík"),salt:value("Sůl"),carbs:value("Sacharidy")};
  return result.kcal!==null&&(result.protein!==null||result.carbs!==null||result.fat!==null)?result:null;
}
function parseTopreceptyRecipe(html, link){
  const titleMatch=html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title=htmlText(titleMatch?.[1]||"");
  const sectionMatch=html.match(/Suroviny\s+pro[\s\S]*?<\/(?:section|div)>/i);
  const marker=html.search(/Suroviny\s+pro/i);
  const procedure=html.search(/Postup\s+přípravy/i);
  const ingredientHtml=marker>=0?html.slice(marker,procedure>marker?procedure:marker+30000):"";
  const items=[...ingredientHtml.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
    .map(m=>htmlText(m[1])).filter(x=>x && !/menší porce|větší porce|porce$/i.test(x));
  const ingredients=[];
  for(const item of items){
    const cleaned=item.replace(/^\s*\d+[.)]\s*/,"").trim();
    if(!cleaned)continue;
    const m=cleaned.match(/^((?:cca\s*)?(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[,.]\d+)?)(?:\s*[-–]\s*\d+(?:[,.]\d+)?)?\s*(?:ml|l|g|kg|dkg|mg|lžic|lžíce|lžičky|lžiček|ks|kusy|kusů|stroužky|špetky|hrsti|plátky|balení)?)(?:\s+)(.+)$/i);
    if(m) ingredients.push({measure:m[1].trim(),name:m[2].trim()});
    else ingredients.push({measure:"",name:cleaned});
  }
  const imageMatch=html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i);
  const recipeId=(link.match(/\/recept\/([0-9]+)/)||[])[1]||"";
  const meal={idMeal:"toprecepty_"+recipeId,strMeal:title,strMealThumb:imageMatch?decodeHtml(imageMatch[1]):"",strArea:"Česká kuchyně",strCategory:"Recept",source:"Toprecepty.cz",sourceUrl:link};
  ingredients.slice(0,20).forEach((item,i)=>{meal["strIngredient"+(i+1)]=item.name;meal["strMeasure"+(i+1)]=item.measure;});
  const instructions=html.match(/Postup\s+přípravy[\s\S]*?(?=<h2|<h3|Poznámka autora|Komentáře)/i);
  meal.strInstructions=instructions?htmlText(instructions[0].replace(/Postup\s+přípravy/i,"")):"";
  const serving=(html.match(/Suroviny\s+pro\s+(\d+)\s+porc/i)||[])[1];
  meal.strYield=serving||"";
  let nutrition=parseTopreceptyNutrition(html);
  if(!nutrition){
    const ld=[...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    for(const item of ld){
      try{
        const parsed=JSON.parse(item[1].trim());
        const nodes=Array.isArray(parsed)?parsed:[parsed,...(parsed["@graph"]||[])];
        const recipe=nodes.find(x=>String(x["@type"]||"").toLowerCase().includes("recipe"));
        const n=recipe?.nutrition;
        if(n){
          const num=x=>{const m=String(x||"").match(/[0-9]+(?:[.,][0-9]+)?/);return m?Number(m[0].replace(",",".")):null;};
          nutrition={kcal:num(n.calories),protein:num(n.proteinContent),carbs:num(n.carbohydrateContent),fat:num(n.fatContent),fiber:num(n.fiberContent),salt:num(n.sodiumContent)};
          if(nutrition.kcal===null)nutrition=null;
        }
      }catch(_){}
      if(nutrition)break;
    }
  }
  meal.npNutrition=nutrition?{status:"source",sourceValues:nutrition,basis:"Hodnoty převzaté přímo ze stránky receptu",matchedIngredients:0,totalIngredients:ingredients.length,per100g:null,note:"Údaje pocházejí přímo ze zdrojového receptu; jejich základ (porce nebo 100 g) závisí na uvedení na webu."}:null;
  return meal;
}
function normalizeRecipeText(value){
  return String(value||"").normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}
async function searchToprecepty(query){
  const searchUrls=[
    "https://www.toprecepty.cz/vyhledavani-receptu?term="+encodeURIComponent(query),
    "https://www.toprecepty.cz/vyhledavani-receptu?search="+encodeURIComponent(query),
    "https://www.toprecepty.cz/vyhledavani.php?hledam="+encodeURIComponent(query),
    "https://html.duckduckgo.com/html/?q="+encodeURIComponent("site:toprecepty.cz/recept "+query),
    "https://www.google.com/search?q="+encodeURIComponent("site:toprecepty.cz/recept "+query)
  ];
  const candidates=[];
  for(const searchUrl of searchUrls){
    try{
      const response=await fetch(searchUrl,{headers:{Accept:"text/html","User-Agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}});
      if(!response.ok)continue;
      const html=await response.text();
      const found=[];
      for(const match of html.matchAll(/https?:\\/\\/(?:www\\.)?toprecepty\\.cz\\/recept\\/[0-9]+-[^"'&<>\\s\\\\]+/gi))found.push(match[0]);
      for(const match of html.matchAll(/href=["']([^"']*\\/recept\\/[0-9]+-[^"']*)["']/gi)){
        try{found.push(new URL(decodeHtml(match[1]),"https://www.toprecepty.cz").href);}catch(_){}
      }
      for(const match of html.matchAll(/uddg=([^&"']+)/g)){try{const u=decodeURIComponent(match[1]);if(/^https?:\\/\\/(?:www\\.)?toprecepty\\.cz\\/recept\\/[0-9]+-/i.test(u))found.push(u);}catch(_){}}
      for(const link of found){
        const clean=link.replace(/&amp;.*/,"").replace(/\\\\.*$/,"");
        if(!candidates.includes(clean))candidates.push(clean);
      }
    }catch(_){}
    if(candidates.length>=30)break;
  }
  const queryTerms=normalizeRecipeText(query).split(/\\s+/).filter(x=>x.length>=3);
  const meals=[];
  for(const link of candidates.slice(0,30)){
    try{
      const page=await fetch(link,{headers:{Accept:"text/html","User-Agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}});
      if(!page.ok)continue;
      const meal=parseTopreceptyRecipe(await page.text(),link);
      if(!meal.strMeal)continue;
      const title=normalizeRecipeText(meal.strMeal);
      const matched=queryTerms.filter(term=>title.includes(term));
      if(queryTerms.length && !matched.length)continue;
      meal.searchRelevance=queryTerms.length?matched.length/queryTerms.length:1;
      meals.push(meal);
    }catch(_){}
  }
  meals.sort((a,b)=>b.searchRelevance-a.searchRelevance);
  return meals.slice(0,8).map(({searchRelevance,...meal})=>meal);
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);

    if (url.pathname === "/") {
      return json({
        ok: true,
        service: "NutriPulse API",
        status: "online",
        health: "/health",
        routes: ["/foods/search?q=...", "/recipes/search?q=...", "/usda/search?q=..."],
      });
    }

    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "NutriPulse online data proxy",
        version: "4.0",
        routes: ["/foods/search", "/recipes/search (Toprecepty + fallback)", "/recipes/nutrition", "/usda/search", "/translate"],
      });
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    const query = (url.searchParams.get("q") || "").trim().slice(0, 100);

    try {
      if (url.pathname === "/translate") {
        const sourceText=(url.searchParams.get("text")||"").trim();
        if(!sourceText)return json({error:"Text is required"},400);
        if(sourceText.length>500)return json({error:"Text is too long"},400);
        let translated="";
        // Google Translate's public web endpoint is tried first; MyMemory is a fallback.
        try{
          const google=new URL("https://translate.googleapis.com/translate_a/single");
          google.searchParams.set("client","gtx");
          google.searchParams.set("sl","en");
          google.searchParams.set("tl","cs");
          google.searchParams.set("dt","t");
          google.searchParams.set("q",sourceText);
          const response=await fetch(google,{headers:{Accept:"application/json"}});
          if(response.ok){
            const data=await response.json();
            translated=(data[0]||[]).map(part=>part&&part[0]||"").join("").trim();
          }
        }catch(_){}
        if(!translated){
          try{
            const api=new URL("https://api.mymemory.translated.net/get");
            api.searchParams.set("q",sourceText);
            api.searchParams.set("langpair","en|cs");
            const response=await fetch(api,{headers:{Accept:"application/json"}});
            if(response.ok){
              const data=await response.json();
              translated=String(data.responseData?.translatedText||"").trim();
            }
          }catch(_){}
        }
        if(!translated)return json({error:"Translation providers unavailable"},502);
        return json({translated:translated.replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/&amp;/g,"&")});
      }

      if (url.pathname === "/foods/search") {
        if (query.length < 2) return json({ error: "Query must contain at least 2 characters" }, 400);
        const products=[];
        let offError=null;
        try{
          // Use the stable legacy search endpoint: some deployments of the v2
          // endpoint ignore search_terms and return unrelated first-page products.
          const api=new URL("https://world.openfoodfacts.org/cgi/search.pl");
          api.searchParams.set("search_terms",query);
          api.searchParams.set("search_simple","1");
          api.searchParams.set("action","process");
          api.searchParams.set("json","1");
          api.searchParams.set("page_size","40");
          api.searchParams.set("fields","code,product_name,product_name_cs,generic_name,generic_name_cs,brands,categories,image_front_small_url,image_url,nutriments,additives_tags,nova_group");
          api.searchParams.set("lc","cs");
          const response=await fetch(api,{headers:{Accept:"application/json","User-Agent":"NutriPulse/1.2 (personal nutrition app)"}});
          if(!response.ok) throw new Error("Open Food Facts HTTP "+response.status);
          const data=await response.json();
          const normalizeSearch=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
          const terms=normalizeSearch(query).split(/\s+/).filter(Boolean);
          for(const p of data.products||[]){
            const n=p.nutriments||{};
            let kcal=toNumber(n["energy-kcal_100g"]);
            if(kcal===null){const kj=toNumber(n["energy-kj_100g"]);if(kj!==null)kcal=kj/4.184;}
            const name=p.product_name_cs||p.product_name||p.generic_name_cs||p.generic_name||"";
            const searchable=normalizeSearch([p.product_name_cs,p.product_name,p.generic_name_cs,p.generic_name,p.brands].join(" "));
            if(!name||kcal===null||!terms.some(term=>searchable.includes(term)))continue;
            products.push({id:"off_"+(p.code||""),code:p.code||"",name,brand:(p.brands||"").split(",")[0].trim(),category:p.categories||"Online katalog",
              kcal,p:toNumber(n.proteins_100g),c:toNumber(n.carbohydrates_100g),f:toNumber(n.fat_100g),
              fib:toNumber(n.fiber_100g),sugar:toNumber(n.sugars_100g),salt:toNumber(n.salt_100g),satFat:toNumber(n["saturated-fat_100g"]),
              photoUrl:p.image_front_small_url||p.image_url||"",source:"Open Food Facts",sourceUrl:p.code?"https://world.openfoodfacts.org/product/"+p.code:"https://world.openfoodfacts.org",packageSize:100});
          }
        }catch(error){offError=String(error.message||error);}
        let usdaError=null;
        if(products.length<5){
          try{
            const key=env.USDA_API_KEY||USDA_DEMO_KEY;
            const response=await fetch("https://api.nal.usda.gov/fdc/v1/foods/search?api_key="+encodeURIComponent(key),{
              method:"POST",headers:{Accept:"application/json","Content-Type":"application/json"},
              body:JSON.stringify({query,pageSize:15,dataType:["Foundation","SR Legacy","Branded"]})
            });
            if(!response.ok)throw new Error("USDA HTTP "+response.status);
            const data=await response.json();
            for(const f of data.foods||[]){
              const n=foodNutrients(f);if(n.kcal===null)continue;
              const name=f.description||"Unnamed food";
              if(products.some(x=>x.name.toLowerCase()===name.toLowerCase()))continue;
              products.push({id:"usda_"+f.fdcId,name,brand:f.brandOwner||"USDA FoodData Central",category:f.dataType||"USDA",
                kcal:n.kcal,p:n.protein,c:n.carbs,f:n.fat,fib:n.fiber,sugar:n.sugar,
                salt:n.sodium===null?null:n.sodium*2.5/1000,satFat:null,photoUrl:"",
                source:"USDA FoodData Central",sourceUrl:"https://fdc.nal.usda.gov/food-details/"+f.fdcId+"/nutrients",packageSize:100});
            }
          }catch(error){usdaError=String(error.message||error);}
        }
        return json({products,source:products.some(x=>x.source==="Open Food Facts")?"Open Food Facts"+(products.some(x=>x.source==="USDA FoodData Central")?" + USDA":""):"USDA FoodData Central",
          basis:"per 100 g",fallback:!!offError,errors:{openFoodFacts:offError,usda:usdaError}});
      }

      if (url.pathname === "/recipes/search") {
        if (query.length < 2) return json({ error: "Query must contain at least 2 characters" }, 400);
        try {
          const topResults=await searchToprecepty(query);
          if(topResults.length)return json({meals:topResults,source:"Toprecepty.cz",nutritionProvided:true});
        } catch(error) {
          // Continue to the secondary catalogue if the web search is temporarily unavailable.
        }

        if (query.length < 2) return json({ error: "Query must contain at least 2 characters" }, 400);
        const api="https://www.themealdb.com/api/json/v1/1/search.php?s="+encodeURIComponent(query);
        const response=await fetch(api,{headers:{Accept:"application/json","User-Agent":"NutriPulse/1.2"}});
        if(!response.ok)return json({error:"TheMealDB HTTP "+response.status},502);
        const data=await response.json();
        return json({meals:data.meals||[],source:"TheMealDB",nutritionProvided:false,
          nutritionEndpoint:"/recipes/nutrition?id=THEMEALDB_ID"});
      }
      if (url.pathname === "/recipes/nutrition") {
        const id=(url.searchParams.get("id")||"").trim();
        if(/^toprecepty_\d{1,12}$/.test(id)){
          const recipeId=id.slice("toprecepty_".length);
          const requestedUrl=url.searchParams.get("url")||"";
          let link="https://www.toprecepty.cz/recept/"+recipeId+"-/";
          if(requestedUrl){
            try{
              const candidate=new URL(requestedUrl);
              if(candidate.hostname==="www.toprecepty.cz"&&candidate.pathname.startsWith("/recept/"+recipeId+"-"))link=candidate.href;
            }catch(_){}
          }
          const page=await fetch(link,{headers:{Accept:"text/html","User-Agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"}});
          if(!page.ok)return json({error:"Toprecepty HTTP "+page.status},502);
          const meal=parseTopreceptyRecipe(await page.text(),link);
          if(!meal.strMeal)return json({error:"Recipe not found on Toprecepty"},404);
          if(meal.npNutrition?.sourceValues)return json({mealId:id,mealName:meal.strMeal,nutrition:{status:"source",sourceValues:meal.npNutrition.sourceValues,note:meal.npNutrition.note},source:"Toprecepty.cz"});
          const nutrition=await calculateMealNutrition(meal,env.USDA_API_KEY);
          return json({mealId:id,mealName:meal.strMeal,nutrition,source:"USDA FoodData Central + Toprecepty.cz",recipe:meal});
        }
        if(!/^\d{1,12}$/.test(id))return json({error:"A valid recipe id is required."},400);
        const api="https://www.themealdb.com/api/json/v1/1/lookup.php?i="+encodeURIComponent(id);
        const response=await fetch(api,{headers:{Accept:"application/json","User-Agent":"NutriPulse/1.2"}});
        if(!response.ok)return json({error:"TheMealDB HTTP "+response.status},502);
        const data=await response.json();const meal=data.meals?.[0];
        if(!meal)return json({error:"Recipe not found"},404);
        const nutrition=await calculateMealNutrition(meal,env.USDA_API_KEY);
        return json({mealId:id,mealName:meal.strMeal,nutrition,source:"USDA FoodData Central + TheMealDB"});
      }

      if (url.pathname === "/usda/search") {
        if (query.length < 2) return json({ error: "Query must contain at least 2 characters" }, 400);
        if (!env.USDA_API_KEY) {
          return json({ error: "Missing USDA_API_KEY Worker secret" }, 503);
        }

        const api = new URL("https://api.nal.usda.gov/fdc/v1/foods/search");
        api.searchParams.set("api_key", env.USDA_API_KEY);
        const response = await fetch(api, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            query,
            pageSize: 15,
            dataType: ["Foundation", "SR Legacy", "Branded"],
          }),
        });
        if (!response.ok) {
          return json({ error: `USDA HTTP ${response.status}` }, 502);
        }

        const data = await response.json();
        const foods = (data.foods || []).map(food => ({
          fdcId: food.fdcId,
          description: food.description || "Unnamed food",
          brandOwner: food.brandOwner || "",
          dataType: food.dataType || "",
          kcal: nutrient(food, 1008),
          protein: nutrient(food, 1003),
          carbs: nutrient(food, 1005),
          fat: nutrient(food, 1004),
          fiber: nutrient(food, 1079),
          sugar: nutrient(food, 2000),
          sodium: nutrient(food, 1093),
        }));

        return json({
          foods,
          totalHits: data.totalHits || 0,
          source: "USDA FoodData Central",
          basis: "per 100 g",
        });
      }

      return json({ error: "Not found" }, 404);
    } catch (error) {
      return json(
        { error: "Upstream request failed", detail: String(error).slice(0, 160) },
        502
      );
    }
  },
};
