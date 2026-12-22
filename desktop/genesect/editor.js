const $=id=>document.getElementById(id);
function updateThemeTitle(){
 const brand=parent.document.querySelector('#logo img');
 document.title=document.querySelector('#topBar .brand span').textContent=brand.alt;
 document.querySelector('#stageEmpty img').src=brand.getAttribute('src');
 const title=document.documentElement.dataset.theme==='light'?'Включить тёмную тему':'Включить светлую тему';
 $('themeSwitch').title=title;
 $('themeSwitch').setAttribute('aria-label',title);
}
$('themeSwitch').onclick=async()=>{
 const theme=document.documentElement.dataset.theme==='light'?'dark':'light';
 host.setTheme(theme);
 $('themeSwitch').disabled=true;
 $('themeNote').hidden=true;
 try{await call('theme',{theme})}
 catch{ $('themeNote').textContent='Не удалось сохранить тему. Она действует до перезагрузки.';$('themeNote').hidden=false }
 finally{$('themeSwitch').disabled=false}
};
document.addEventListener('invalid',e=>{
 const panel=e.target.closest('details');
 if(panel)panel.open=true;
},true);
function drawRatio(box,width,height,size=18){
 const valid=Number.isSafeInteger(width)&&width>0&&Number.isSafeInteger(height)&&height>0;
 const a=valid?pixelSide(width):1,b=valid?pixelSide(height):1;
 const rect=box.querySelector('i');
 const span=box.querySelector('span');
 rect.style.width=Math.max(2,Math.round(a*size/Math.max(a,b)))+'px';
 rect.style.height=Math.max(2,Math.round(b*size/Math.max(a,b)))+'px';
 if(span){
  let x=a,y=b;
  while(y)[x,y]=[y,x%y];
  span.textContent=valid?(String(a/x).length+String(b/x).length>5?(a/b).toFixed(2):a/x+':'+b/x):'—';
 }
}

let state={}, pending=false, timer, version=0;
const savedHeights=new Map(Object.entries(HEIGHTS_HERE));
const heightRenderers=new Map(),foldRenderers=new Map();
let heightWrites=Promise.resolve();
function writeHeight(key,height){
 host.blockHeights.set(key,height);
 if(height===null)savedHeights.delete(key);else savedHeights.set(key,height);
 heightWrites=heightWrites.then(()=>call('layout/height',{key,height})).catch(()=>{
  $('themeNote').textContent='Не удалось сохранить высоту блока. Размер действует до перезагрузки.';
  $('themeNote').hidden=false;
 });
}
function resizeBlock(target,label,min,{fold,tags,sharedName}={}){
 const key='block-'+(sharedName||target.id);
 const below=target.matches('textarea');
 const fields=tags?[target,tags]:[target];
 const grip=document.createElement('div');
 grip.setAttribute('aria-label','Высота — '+label);
 grip.className='heightGrip';grip.tabIndex=0;
 grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','horizontal');
 if(target.id)grip.setAttribute('aria-controls',target.id);
 grip.title='Потяните для изменения высоты. Двойной щелчок или Home — вернуть исходную высоту.';
 if(fold)grip.title+=' Потяните вниз, чтобы свернуть панель, или вверх, чтобы развернуть.';
 if(below){
  grip.classList.add('promptGrip');
  fields.at(-1).after(grip);
 }else target.before(grip);
 const maximum=()=>below?3200:Math.max(min,Math.min(3200,innerHeight-240));
 const limit=n=>Math.max(min,Math.min(maximum(),Math.round(n)));
 const size=()=>Math.round((tags&&!tags.hidden?tags:target).getBoundingClientRect().height);
 function render(value){
  for(const field of fields){
   field.classList.toggle('sized',value!=null);
   if(value==null)field.style.removeProperty('--block-height');
   else field.style.setProperty('--block-height',value+'px');
  }
  const folded=fold&&target.classList.contains('collapsed');
  grip.setAttribute('aria-valuemin',folded?size():min);
  grip.setAttribute('aria-valuemax',maximum());
  const actual=folded?size():limit(size()||value||min);
  grip.setAttribute('aria-valuenow',actual);
  grip.setAttribute('aria-valuetext',folded?'Свёрнуто':value==null?'Автоматически':actual+' пикс.');
 }
 // Scene editors are disposable. Restore their shared size when the dialog opens.
 if(!sharedName)heightRenderers.set(key,render);
 render(savedHeights.get(key));
 function commit(value){
  render(value);
  if((savedHeights.get(key)??null)!==value)writeHeight(key,value);
 }
 let drag=null;
 grip.onfocus=()=>render(savedHeights.get(key));
 grip.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||drag)return;
  e.preventDefault();grip.focus({preventScroll:true});grip.setPointerCapture(e.pointerId);
  const folded=!!fold&&target.classList.contains('collapsed');
  drag={id:e.pointerId,start:e.clientY,height:size(),folded,snapped:folded};
  grip.classList.add('moving');document.body.classList.add('sizing');
 };
 grip.onpointermove=e=>{
  if(drag?.id!==e.pointerId)return;
  const delta=e.clientY-drag.start;
  if(Math.abs(delta)<3&&drag.value==null&&drag.snapped===drag.folded)return;
  const height=drag.height+(below?delta:-delta);
  if(fold){
   // Start at the edge the pointer grabbed. A shorter return threshold avoids flicker.
   const snapped=drag.folded ? -delta<(drag.snapped?24:8) : height<min-(drag.snapped?8:24);
   if(snapped!==drag.snapped)fold(snapped,{preview:true});
   drag.snapped=snapped;
   if(snapped)return;
  }
  drag.value=limit(height);render(drag.value);
 };
 function finish(e){
  if(drag?.id!==e.pointerId)return;
  const {value,snapped,folded}=drag;drag=null;
  grip.classList.remove('moving');document.body.classList.remove('sizing');
  const done=e.type==='pointerup';
  if(fold&&snapped!==folded)fold(done?snapped:folded,{save:done});
  if(done&&!snapped&&value!=null)commit(value);
  else render(savedHeights.get(key));
 }
 grip.onpointerup=grip.onpointercancel=grip.onlostpointercapture=finish;
 grip.ondblclick=()=>{fold?.(false,{save:true});commit(null)};
 grip.onkeydown=e=>{
  if(drag||!['ArrowUp','ArrowDown','Home','Enter'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  if(fold&&target.classList.contains('collapsed')){
   if(e.key!=='ArrowDown'){fold(false,{save:true});render(savedHeights.get(key))}
   return;
  }
  if(fold&&e.key==='ArrowDown'&&size()<=min){fold(true,{save:true,keyboard:true});return}
  const delta=(e.shiftKey?64:16)*(e.key==='ArrowUp'?-1:1);
  commit(e.key.startsWith('Arrow')?limit(size()+(below?delta:-delta)):null);
 };
 return ()=>render(savedHeights.get(key));
}
function prepareBlock(block){
 if(!block.matches('.editor,.promptBlock')){
  const inner=document.createElement('div'),head=block.firstElementChild;
  inner.className='blockContents';
  while(head.nextSibling)inner.append(head.nextSibling);
  block.append(inner);
 }
}
const editorIds=['template','negative'];
function measure(id){
 const box=$(id),stats=$(id+'Stats'),n=Array.from(box.value).length;
 const lines=box.value.split('\n').length;
 stats.textContent=lines.toLocaleString('ru')+' стр.  ·  '+n.toLocaleString('ru')+' / 16 000';
 stats.classList.toggle('over',n>16000);
}
for(const id of editorIds)measure(id);
const fields=[...editorIds,'count','w','h','steps','guidance','seed'];
const hiresFields=['scale','denoise','refine','upscaler'];
$('batchMode').replaceChildren(...Array.from($('plainMode').options,option=>option.cloneNode(true)));
const limits={};
const defaultFormats=[[1024,1024],[1216,912],[912,1216],[1280,720],[720,1280]];
const formatRows=defaultFormats.map(([width,height],i)=>{
 const row=document.createElement('div');
 row.className='formatChoice';
 row.innerHTML='<label><input type="checkbox" checked><b aria-hidden="true"><i></i></b><span></span></label>'+
   '<input type="number" min="1" step="1" required><span aria-hidden="true">×</span>'+
   '<input type="number" min="1" step="1" required><small></small>';
 const [check,w,h]=row.querySelectorAll('input');
 w.id='formatW'+i;h.id='formatH'+i;
 w.setAttribute('aria-label','Ширина формата '+(i+1));
 h.setAttribute('aria-label','Высота формата '+(i+1));
 w.value=width;h.value=height;
 $('formatRows').append(row);
 const presets=['plain','batch'].map(prefix=>{
  const preset=document.createElement('button');
  preset.type='button';
  preset.innerHTML='<b aria-hidden="true"><i></i></b><span></span>';
  preset.onclick=()=>setSizePair(prefix==='plain'?['plainW','plainH']:['w','h'],w.value,h.value);
  $(prefix+'Formats').append(preset);
  return preset;
 });
 return {check,w,h,presets,label:row.querySelector('label span'),note:row.querySelector('small')};
});
function setSizePair(pair,width,height){
 const [w,h]=pair.map($);
 w.value=width;h.value=height;
 for(const field of [w,h])field.dispatchEvent(new Event('input',{bubbles:true}));
}
function renderFormats(){
 // Each size is available independently of the randomizer's enabled checkboxes.
 for(const {w,h,presets} of formatRows){
  const width=w.valueAsNumber,height=h.valueAsNumber;
  for(const preset of presets){
   drawRatio(preset,width,height);
   preset.disabled=![width,height].every(n=>Number.isSafeInteger(n)&&n>0);
   preset.title=preset.disabled?'Размер не задан':width+' × '+height+' px';
   preset.setAttribute('aria-label',preset.textContent+' · '+preset.title);
  }
 }
}
function formatData(){
 const formats=formatRows.map(({check,w,h})=>({enabled:check.checked,w:w.value,h:h.value}));
 return {size_pool:{enabled:$('randomSize').checked,formats}};
}
function restoreFormats(pool){
 $('randomSize').checked=!!pool?.enabled;
 formatRows.forEach(({check,w,h},i)=>{
  const saved=pool?.formats?.[i];
  check.checked=saved?saved.enabled:!pool;
  w.value=saved?.w??defaultFormats[i][0];h.value=saved?.h??defaultFormats[i][1];
 });
 renderFormats();
}
const pixelSide=v=>Math.max(256,Math.round(v/16)*16);
renderFormats();
function describeSize(w,h,out,plain,perRow=false){
 if(![w,h].every(n=>Number.isSafeInteger(n)&&n>0)){out.textContent='Введите ширину и высоту в пикселях.';return ''}
 const a=pixelSide(w),b=pixelSide(h);
 const prefix=plain==='lab'?'lab':'plain';
 const high=$(plain?prefix+'Mode':'batchMode').value!=='base';
 const scale=Number($(plain?prefix+'Scale':'scale').value);
 const max=limits.max_side||2048;
 const multiple=Math.max(16,limits.multiple||16);
 const note=[];
 if(w!==a||h!==b)note.push('Размер кадра '+a+' × '+b+' (шаг 16 px, минимум 256 px).');
 if(limits.max_side&&Math.max(a,b)>max)note.push('Предел загруженной модели — '+max+' px на сторону.');
 if(a%multiple||b%multiple)note.push('Эта модель требует шаг '+multiple+' px.');
 let dimensions='';
 if(high&&Math.max(a,b)>=Math.min(max,2048)){
  note.push('Для Upscale уменьшите исходный размер.');
 }else if(high&&scale>1){
  const factor=Math.min(scale,Math.min(max,2048)/Math.max(a,b));
  const snap=n=>{const x=n*factor/multiple;return (x%1===.5?Math.round(x/2)*2:Math.round(x))*multiple};
  dimensions=snap(a)+' × '+snap(b);
  if(plain==='lab'||perRow)note.push('После Upscale ≈ '+dimensions+'.');
 }
 out.textContent=note.join(' ');
 out.title='В любое поле размера можно вставить 1216 × 912';
 return dimensions;
}
function renderSize(plain){
 const out=$(plain?'plainDims':'batchDims');
 if(!plain){
  const random=$('randomSize').checked;
  $('formatList').hidden=!random;$('fixedSize').hidden=$('ratioPreview').hidden=random;
  if(random){
   const chosen=new Set();
   for(const {check,w,h,label,note} of formatRows){
    w.disabled=h.disabled=!check.checked;
    const a=w.valueAsNumber,b=h.valueAsNumber;
    drawRatio(label.parentElement.querySelector('b'),a,b);
    const valid=[a,b].every(n=>Number.isSafeInteger(n)&&n>0);
    let x=pixelSide(a),y=pixelSide(b);
    if(valid){
     let u=x,v=y;
     while(v)[u,v]=[v,u%v];
     label.textContent=x/u+':'+y/u;
    }else label.textContent='—';
    check.setAttribute('aria-label','Формат '+w.value+' × '+h.value);
    note.textContent='';
    if(!check.checked)continue;
    describeSize(a,b,note,false,true);
    if(!valid)continue;
    const key=x+'x'+y;
    if(chosen.has(key))note.textContent='Этот размер уже выбран и учитывается один раз.';
    chosen.add(key);
   }
   out.textContent=chosen.size?'':'Отметьте хотя бы один формат и укажите его размер.';
   return '';
  }
 }
 const [w,h]=(plain?['plainW','plainH']:['w','h']).map(id=>$(id).valueAsNumber);
 if(!plain)drawRatio($('ratioPreview'),w,h);
 return describeSize(w,h,out,plain);
}
$('formatOptions').addEventListener('input',refresh);
$('formatRows').addEventListener('input',renderFormats);
for(const pair of [['w','h'],['plainW','plainH'],['labW','labH'],...formatRows.map(({w,h})=>[w.id,h.id])]){
 for(const id of pair)$(id).addEventListener('paste',event=>{
  if($(id).readOnly)return;
  const match=event.clipboardData?.getData('text/plain').match(/^\s*(\d+)\s*[xх×✕*]\s*(\d+)\s*(?:px)?\s*$/iu);
  if(!match)return;
  event.preventDefault();
  setSizePair(pair,match[1],match[2]);
 });
}
for(const id of ['plainW','plainH','plainScale'])$(id).addEventListener('input',()=>renderSize(true));
function updateProcessing(mode,panel,extra,denoise){
 panel.hidden=panel.disabled=mode==='base';
 extra.hidden=mode!=='upscale';
 denoise.min=mode==='upscale'?'0.01':'0';
}
function refresh(){
 const mode=$('batchMode').value;
 updateProcessing(mode,$('hiPanel'),$('batchExtra'),$('denoise'));
 $('denoiseHint').hidden=mode!=='hires';
 $('hiresNotice').hidden=mode!=='hires'||!$('hiresLoras').querySelector('.loraEntry');
 const estimate=renderSize(false);
 $('estimate').textContent=estimate?'≈ '+estimate:'';
 renderSize(true);
}
for(const id of ['batchMode','scale','w','h'])$(id).oninput=refresh;
refresh();
function values(ids){return Object.fromEntries(ids.map(id=>[id,$(id).value]))}
const globalLoras=$('globalLoras');
const hiresLoras=$('hiresLoras'),upscaleLoras=$('upscaleLoras');
const plainLoras=$('plainLoras'),plainHiresLoras=$('plainHiresLoras'),labHiresLoras=$('labHiresLoras');
const plainPanel=row=>row===plainLoras||row===plainHiresLoras||row===labHiresLoras||row.classList.contains('labVariant');
const isHiresPanel=row=>row===hiresLoras||row===upscaleLoras||row===plainHiresLoras||row===labHiresLoras;
const loraPanels=()=>[globalLoras,hiresLoras,upscaleLoras,plainLoras,plainHiresLoras,labHiresLoras,...sceneRows(),...$('sceneDraft').children,...$('labRows').children];
const randomizeLoras=$('randomizeLoras');
let catalog=null, loadingLoras=false;
function loraCaption(entries){
 return entries.length?'LoRA · '+entries.map(l=>l.id+' × '+l.weight).join(' · '):'Без LoRA';
}
function readLoras(row){
 return Array.from(row.querySelectorAll('.loraEntry'),el=>{
  const trigger=el.querySelector('.loraTrigger').value.trim();
  const chance=el.querySelector('.loraChance')?.value.trim();
  return {id:el.dataset.id,weight:el.querySelector('.loraWeight').value.trim(),...(trigger?{trigger}:{}),
   ...(row===globalLoras&&(randomizeLoras.checked||chance!=='50')?{chance}:{})};
 });
}
function updateChances(){
 const on=randomizeLoras.checked;
 $('chanceHint').textContent=on?
  'Шанс от 0 до 100 % для каждой LoRA отдельно, на каждый кадр. Могут выпасть несколько или ни одной. 100 % — всегда, 0 % — никогда.':
  'Общие LoRA применяются ко всем кадрам в порядке добавления. При выключенном случайном выборе заданные шансы сохраняются.';
 for(const box of globalLoras.querySelectorAll('.chanceBox')){
  box.hidden=!on;
  const input=box.querySelector('input');
  input.disabled=!on;
  const value=input.value.trim().replace(',','.');
  const valid=value!==''&&Number(value)>=0&&Number(value)<=100;
  input.setAttribute('aria-invalid',String(on&&!valid));
 }
 const summary=$('globalLoraBlock').querySelector('.loraSummary');
 const names=readLoras(globalLoras).map(l=>l.id+(on?' ('+(l.chance||'…')+'%)':''));
 summary.textContent=(on?' · случайный выбор':'')+(names.length?' · '+names.join(', '):'');
 summary.title=names.join(', ');
}
function showInherited(row,common){
 const note=row.querySelector('.loraInheritance');
 note.textContent=common.length?'Общие LoRA · '+common.map(l=>l.id+' × '+l.weight+(randomizeLoras.checked?' ('+(l.chance||'…')+'%)':'')).join(', ')+
  (randomizeLoras.checked?'. LoRA, добавленная в сцену, применяется независимо от шанса.':'. Добавьте ту же LoRA в сцену для замены веса.')+
  ' Пустое поле слов сохраняет общие слова.':'';
 for(const el of row.querySelectorAll('.loraEntry')){
  const inherited=common.find(l=>l.id===el.dataset.id);
  el.querySelector('.loraTrigger').placeholder=inherited?.trigger?'Общие · '+inherited.trigger:'Необязательно, через запятую';
 }
}
function refreshInherited(){
 updateChances();
 const common=readLoras(globalLoras);
 for(const row of sceneRows())showInherited(row,common);
}
function updateLoraPanel(row){
 const panel=row.querySelector('.loraPanel'),picker=panel.querySelector('select');
 const entries=panel.querySelectorAll('.loraEntry'), used=new Set();
 for(const el of entries){
  const id=el.dataset.id, title=el.querySelector('strong');
  used.add(id);
  const missing=catalog&&!catalog.loras.some(l=>l.id===id);
  title.textContent=id+(missing?' · нет в списке':'');
  title.classList.toggle('problem',!!missing);
 }
 if(row!==globalLoras){
  const summary=row===hiresLoras?$('hiresLoraBlock').querySelector('.loraSummary'):panel.querySelector('summary span');
  summary.title=[...used].join(', ');
  summary.textContent=used.size?' · '+summary.title:'';
 }
 const available=(catalog?.loras||[]).filter(l=>!used.has(l.id));
 const full=used.size>=8;
 picker.disabled=loadingLoras||full||!available.length;
 const label=loadingLoras?'Загрузка…':full?'Выбрано 8 LoRA':available.length?'Выберите LoRA':
             catalog?.loras.length?'Все доступные LoRA добавлены':'Нет доступных LoRA';
 picker.replaceChildren(new Option(label,''));
 for(const l of available){
  const title=l.display_name&&l.display_name!==l.id?l.display_name+' ('+l.id+')':l.id;
  picker.add(new Option(title+(l.source==='hub'?' · загрузка из Hub':''),l.id));
 }
 panel.querySelector('.loraRefresh').disabled=loadingLoras;
 panel.querySelector('.loraNote').textContent=loadingLoras?'':catalog?.error||'';
 if(row===globalLoras)refreshInherited();
 else if(row===hiresLoras)refresh();
 else if(row!==upscaleLoras&&!plainPanel(row))showInherited(row,readLoras(globalLoras));
}
async function loadLoras(force=false){
 if(loadingLoras&&force!==true)return;
 const version=++lorasRev;
 loadingLoras=true;loraPanels().forEach(updateLoraPanel);
 try{const data=await call('loras',engineValues());if(version===lorasRev)catalog=data}
 catch(e){if(version===lorasRev)catalog={loras:[],error:e.message}}
 finally{if(version===lorasRev){loadingLoras=false;loraPanels().forEach(updateLoraPanel)}}
}
function loraChanged(row){
 updateLoraPanel(row);
 if(row.classList.contains('labVariant')){labSummary();return}
 if(!plainPanel(row)&&row!==upscaleLoras){markChanges();scheduleValidation()}
}
function appendLora(row,{id,weight=1,trigger='',chance=50}){
 const el=$('loraTemplate').content.firstElementChild.cloneNode(true);
 el.dataset.id=id;
 const level=el.querySelector('.loraWeight');
 level.value=weight;level.setAttribute('aria-label','Вес LoRA '+id);
 if(row.classList.contains('labVariant')){
  level.inputMode='text';level.placeholder='0.4 0.7 1';
  level.parentElement.firstChild.textContent='Вес или ряд весов · 0–LORA_MAX_HERE';
  el.querySelector('.loraTrigger').placeholder='Только для этого варианта';
 }
 if(row===globalLoras){
  const percent=el.querySelector('.loraChance');
  percent.value=chance;percent.setAttribute('aria-label','Шанс LoRA '+id+', %');
 }else el.querySelector('.chanceBox').remove();
 const words=el.querySelector('.loraTrigger');
 words.value=trigger;words.setAttribute('aria-label','Слова активации '+id);
 const remove=el.querySelector('button');
 remove.setAttribute('aria-label','Убрать LoRA '+id);
 remove.onclick=()=>{
  el.remove();loraChanged(row);
  row.querySelector('.loraPicker').focus();
 };
 if(row===globalLoras){
  const move=document.createElement('button');
  move.type='button';move.className='moveHires';move.textContent='В Upscale';
  move.title='Перенести в «LoRA для Upscale» с весом и словами активации';
  move.setAttribute('aria-label','Перенести '+id+' в Upscale');
  move.onclick=()=>{
   const list=readLoras(hiresLoras);
   if(list.some(x=>x.id===id)||list.length>=8){
    $('globalLoraError').textContent=list.some(x=>x.id===id)?
     'Эта LoRA уже выбрана для Upscale. Уберите её из общих, чтобы применять только при увеличении.':'Для Upscale уже выбрано 8 LoRA.';
    return;
   }
   const field=appendLora(hiresLoras,{id,weight:level.value,trigger:words.value});
   el.remove();updateLoraPanel(globalLoras);loraChanged(hiresLoras);
   unfold(field);field.focus();
  };
  remove.before(move);
 }
 row.querySelector('.loraList').append(el);
 return level;
}
function initLoras(row,loras){
 const panel=row.querySelector('.loraPanel');
 if(!panel.querySelector('.loraList'))panel.append($('loraControls').content.cloneNode(true));
 panel.querySelector('.loraList').replaceChildren();
 const picker=panel.querySelector('select');
 if(row===globalLoras)picker.setAttribute('aria-label','Доступные общие LoRA');
 if(row===plainLoras)picker.setAttribute('aria-label','Доступные LoRA первого прохода');
 if(isHiresPanel(row))picker.setAttribute('aria-label','Доступные LoRA для Upscale');
 for(const l of loras)appendLora(row,l);
 if(panel.tagName==='DETAILS')panel.ontoggle=()=>{if(panel.open&&!catalog)loadLoras()};
 panel.querySelector('.loraRefresh').onclick=loadLoras;
 picker.onchange=()=>{
  const l=catalog?.loras.find(item=>item.id===picker.value);
  if(!l)return;
  const common=row===globalLoras||isHiresPanel(row)||plainPanel(row)?null:readLoras(globalLoras).find(entry=>entry.id===l.id);
  const level=appendLora(row,{id:l.id,weight:common?.weight??l.weight_default??1});
  loraChanged(row);level.select();
 };
 updateLoraPanel(row);
}
function groupEnd(text,start){
 let depth=0;
 for(let i=start;i<text.length;i++){
  if(text[i]==='{')depth++;
  if(text[i]==='}'&&--depth===0)return i;
 }
 return -1;
}
function blockOptions(text){
 text=text.trim();
 const wrapped=text.startsWith('{')&&groupEnd(text,0)===text.length-1&&text.includes('|');
 if(wrapped)text=text.slice(1,-1);
 const items=[];
 let start=0;
 for(let i=0;i<text.length;i++){
  if(text[i]==='{'){
   const end=groupEnd(text,i);
   if(end<0)break;
   i=end;
  }else if(text[i]==='|'||(!wrapped&&text[i]==='\n')){
   items.push(text.slice(start,i).trim());start=i+1;
  }
 }
 items.push(text.slice(start).trim());
 return items.filter(Boolean);
}
let sceneId=0;
function sceneRows(){return Array.from($('sceneList').querySelectorAll(':scope > .sceneRow'))}
function sceneSummary(row){
 const name=row.querySelector('.sceneName').value.trim(),snippet=row.querySelector('.sceneSnippet');
 snippet.classList.toggle('named',!!name);
 snippet.textContent=name||row.querySelector('.positive').value.trim().replace(/\s+/g,' ').slice(0,180)||'Без промпта';
 const button=row.querySelector('.sceneEdit'),title=button.querySelector('strong').textContent;
 button.title='Редактировать · '+(name||title)+'\nПеретащите в рандомайзер или нажмите Shift + Enter';
 button.setAttribute('aria-label','Редактировать · '+title+(name?' · '+name:''));
 const maps=row.querySelector('.sceneMaps'),active=row.controlDraft.filter(c=>c.enabled!==false);
 const count=new Set(active.map(c=>c.group)).size;
 maps.textContent=count===1?active.map(c=>c.kind==='depth'?'Depth':'OpenPose').join(' + '):'Наборы · '+count;
 const incomplete=active.some(c=>!c.map||!c.model||(!c.first&&!c.hires)||c.start>=c.end||c.strength<=0);
 maps.classList.toggle('sceneMapWarning',incomplete);
 if(incomplete)maps.textContent+=' · …';
 maps.hidden=!active.length;
}
function editScene(row){
 const dialog=row.querySelector('.sceneDialog');
 if(dialog.open)return;
 promptTags.scene(row);
 dialog.showModal();
 row.querySelector('.sceneScroll').scrollTop=0;
 row.querySelector('.sceneName').focus({preventScroll:true});
 if(!row.controlsMounted){
  row.controlsMounted=true;
  const groups=new Map();
  for(const entry of row.controlDraft){
   if(!groups.has(entry.group))groups.set(entry.group,{});
   groups.get(entry.group)[entry.kind]=entry;
  }
  for(const pair of groups.values())addControlSet(row,pair,groups.size===1);
  syncSceneControls(row);
 }
 if(cnCards(row).length)refreshControls();
}
function disposeScene(row){
 for(const card of row.querySelectorAll('.cnCard'))card.dispose();
 if(row.querySelector('.sceneDialog').open)row.querySelector('.sceneDialog').close();
}
$('sceneHelpOpen').onclick=()=>$('sceneHelp').showModal();
$('sceneHelpClose').onclick=()=>$('sceneHelp').close();
function labelScenes(){
 const rows=sceneRows();
 rows.forEach((row,i)=>{
  const title='Сцена '+(i+1);
  row.querySelector('.sceneEdit strong').textContent=title;
  row.querySelector('.sceneTitle h2').textContent=title;
  sceneSummary(row);
  row.querySelector('legend').textContent=title+' — число персонажей';
  const count=Number(row.querySelector('input[type=radio]:checked').value);
  row.querySelector('.sceneCount').textContent=count+(count===1?' персонаж':' персонажа');
  const tools=row.querySelector('.roleTools');
  tools.setAttribute('aria-label',title+' — вставить роль');
  tools.querySelectorAll('button').forEach((button,j)=>{button.hidden=j>=count});
  row.querySelector('.positive').setAttribute('aria-label',title+' — промпт');
  row.querySelector('.sceneName').setAttribute('aria-label',title+' — название сцены');
  row.querySelector('.sceneGuidance').setAttribute('aria-label',title+' — Guidance');
  row.querySelector('.exclude').setAttribute('aria-label',title+' — негативный промпт');
  row.querySelector('.removeScene').setAttribute('aria-label','Удалить сцену '+(i+1));
 });
 cardDeck.renderRandom('scenes');
}
function bindSceneCover(row,cover){
 const tools=row.querySelector('.sceneCoverTools'),input=tools.querySelector('.coverInput');
 const feedback=tools.querySelector('.coverStatus');
 function display(key){
  row.dataset.cover=key;
  for(const image of row.querySelectorAll('.sceneCover img,.sceneCoverTools img')){
   image.hidden=!key;
   if(key)image.src='/avatar/TOKEN_HERE/'+key;
   else image.removeAttribute('src');
  }
  tools.querySelector('.coverCrop').hidden=tools.querySelector('.coverClear').hidden=!key;
  feedback.textContent='';
 }
 let lastCrop=null;
 async function upload(url,previous=null){
  row.coverSaving=true;tools.inert=true;feedback.textContent='';
  try{
   const image=previous?.image||new Image();
   if(!previous){
    image.src=url;
    try{await image.decode()}catch{throw Error('Не удалось прочитать изображение.')}
   }
   const cropped=await cardDeck.crop(image,previous?.box);
   if(!cropped||!row.isConnected)return;
   feedback.textContent='Сохранение…';
   const result=await call('cards/cover',{image:cropped.encoded});
   if(row.isConnected){lastCrop=cropped;display(result.cover);if(!row.closest('#sceneDraft'))markChanges()}
  }catch(e){feedback.textContent=e.message;host.notify(e.message)}
  finally{
   if(url.startsWith('blob:'))URL.revokeObjectURL(url);
   row.coverSaving=false;tools.inert=false;
  }
 }
 tools.querySelector('.coverGallery').onclick=()=>cardDeck.pickCover(upload);
 tools.querySelector('.coverCrop').onclick=()=>upload(tools.querySelector('img').src,lastCrop);
 tools.querySelector('.coverFile').onclick=()=>input.click();
 input.onchange=()=>{
  const file=input.files[0];input.value='';
  if(!file)return;
  if(!['image/png','image/jpeg','image/webp','image/avif'].includes(file.type)||file.size>32*1024*1024){
   feedback.textContent='Выберите PNG, JPEG, WebP или AVIF до 32 МБ.';return;
  }
  upload(URL.createObjectURL(file));
 };
 tools.querySelector('.coverClear').onclick=()=>{lastCrop=null;display('');markChanges()};
 row.querySelector('.sceneDialog').addEventListener('close',()=>{lastCrop=null});
 display(cover);
}
function addScene({count=1,name:sceneName='',cover='',prompt='',negative='',enabled=true,guidance='',loras=[],controls=[],control_fit=false}={},standalone=false){
 const row=$('sceneRow').content.firstElementChild.cloneNode(true);
 bindSceneCover(row,cover);
 const name='scene'+(++sceneId);
 const edit=row.querySelector('.sceneEdit'),dialog=row.querySelector('.sceneDialog');
 dialog.id=name+'Dialog';
 row.querySelector('.sceneTitle h2').id=name+'Title';
 dialog.setAttribute('aria-labelledby',name+'Title');
 edit.setAttribute('aria-controls',dialog.id);
 edit.onclick=()=>editScene(row);
 row.controlDraft=controls;
 row.querySelector('.sceneFit').checked=control_fit;
 const close=()=>dialog.close();
 row.querySelector('.sceneClose').onclick=close;
 row.querySelector('.sceneDone').onclick=close;
 const save=row.querySelector('.saveScene');
 save.onclick=async()=>{
  const feedback=row.querySelector('.sceneFeedback');
  save.disabled=true;
  try{
   if(row.coverSaving||cnCards(row).some(c=>c.processing()))throw Error('Дождитесь обработки обложки и карт.');
   if(row.controlDraft.some(c=>c.enabled&&!c.map))throw Error('Проверьте обработку карт ControlNet.');
   const card=readScene(row);
   card.name||=row.querySelector('.sceneTitle h2').textContent;
   await call('cards/save',{kind:'scenes',card});
   save.textContent='Сохранено';
   host.notify('В библиотеке · '+card.name);
   cardDeck.reloadShelf();
   setTimeout(()=>{save.textContent='Сохранить в библиотеку'},1700);
  }catch(e){feedback.textContent=e.message;feedback.classList.add('problem')}
  finally{save.disabled=false}
 };
 dialog.onclose=()=>{sceneSummary(row);cardDeck.renderRandom('scenes');markChanges();clearTimeout(timer);validatePrompts()};
 row.querySelector('.sceneRefresh').onclick=()=>refreshControls();
 row.querySelector('.fromLibrary').onclick=()=>openLibrary(row);
 row.querySelector('.addControlSet').onclick=()=>{
  const group=addControlSet(row);
  if(!group)return;
  if(!cnModels.length)refreshControls();
  group.scrollIntoView({block:'nearest'});
  group.querySelector('.setBoth').focus({preventScroll:true});
 };
 row.enabled=enabled;
 if(!standalone)cardDeck.enableSceneDrag(row);
 for(const radio of row.querySelectorAll('input[type=radio]')){
  radio.name=name+'Count';
  radio.checked=Number(radio.value)===count;
 }
 const positive=row.querySelector('.positive'),exclude=row.querySelector('.exclude');
 const level=row.querySelector('.sceneGuidance');
 level.name=name+'Guidance';level.value=guidance;
 positive.name=name+'Prompt';positive.value=prompt;
 const nameInput=row.querySelector('.sceneName');
 nameInput.name=name+'Name';nameInput.value=sceneName;
 positive.id=name+'Prompt';
 row.querySelector('.scenePromptLabel').htmlFor=positive.id;
 for(const button of row.querySelectorAll('.roleTools button')){
  button.onclick=()=>{
   if(positive.classList.contains('viewAsTags')){
    promptTags.append(positive,button.textContent);
    return;
   }
   positive.focus();
   positive.setRangeText(button.textContent,positive.selectionStart,positive.selectionEnd,'end');
   positive.dispatchEvent(new Event('input',{bubbles:true}));
  };
 }
 exclude.name=name+'Negative';exclude.value=negative;
 row.querySelector('details').open=!!negative;
 initLoras(row,loras);
 row.querySelector('.removeScene').onclick=async()=>{
  if((row.dataset.cover||nameInput.value.trim()||positive.value||exclude.value||level.value||readLoras(row).length||row.controlDraft.length)&&
     !await host.ask('Удалить сцену?','Все настройки этой сцены будут удалены из проекта.','Удалить сцену','trash'))return;
  disposeScene(row);row.remove();labelScenes();clearTimeout(timer);validatePrompts();markChanges();
 };
 $(standalone?'sceneDraft':'sceneList').append(row);
 return row;
}
function editLibraryScene(item){
 const row=addScene(item,true),dialog=row.querySelector('.sceneDialog');
 const name=row.querySelector('.sceneName'),save=row.querySelector('.sceneDone');
 const feedback=row.querySelector('.sceneFeedback');
 row.querySelector('.sceneBar').hidden=true;
 row.querySelector('.sceneTitle h2').textContent=item.id?'Редактировать сцену':'Новая сцена';
 row.querySelector('.removeScene').hidden=true;
 row.querySelector('.saveScene').hidden=true;
 save.textContent=item.id?'Сохранить изменения':'Сохранить в библиотеку';
 const roles=()=>{
  const count=Number(row.querySelector('.people input:checked').value);
  row.querySelectorAll('.roleTools button').forEach((button,i)=>button.hidden=i>=count);
 };
 roles();row.querySelector('.people').oninput=roles;
 dialog.onclose=()=>{disposeScene(row);row.remove()};
 dialog.oncancel=e=>{if(dialog.inert)e.preventDefault()};
 dialog.onkeydown=e=>{
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyS'){e.preventDefault();save.click()}
 };
 save.onclick=async()=>{
  if(dialog.inert)return;
  dialog.inert=true;
  try{
   if(row.coverSaving||cnCards(row).some(c=>c.processing()))throw Error('Дождитесь обработки обложки и карт.');
   if(row.controlDraft.some(c=>c.enabled&&!c.map))throw Error('Проверьте обработку карт ControlNet.');
   const card=readScene(row);
   if(!card.name)throw Error('Укажите название сцены.');
   await call(item.id?'cards/update':'cards/save',{kind:'scenes',id:item.id,card});
   dialog.close();cardDeck.reloadShelf(true);host.notify('В библиотеке · '+card.name);
  }catch(e){feedback.textContent=e.message;feedback.classList.add('problem')}
  finally{dialog.inert=false;if(!name.value.trim())name.focus()}
 };
 editScene(row);
 const initial=JSON.stringify(readScene(row));
 dialog.hasDraft=()=>row.coverSaving||cnCards(row).some(c=>c.processing())||JSON.stringify(readScene(row))!==initial;
}
function setScenes(scenes){
 for(const row of sceneRows())disposeScene(row);
 $('sceneList').replaceChildren();
 for(const scene of scenes)addScene(scene);
 labelScenes();
}
$('addScene').onclick=()=>{
 const row=addScene({enabled:false});labelScenes();editScene(row);clearTimeout(timer);validatePrompts();markChanges();
};
$('sceneList').addEventListener('input',event=>{
 if(event.target.closest('.sceneControl'))return;
 if(event.target.matches('.sceneName'))return;
 if(event.target.matches('input[type=radio],input[type=checkbox]')){labelScenes();clearTimeout(timer);validatePrompts()}
 else scheduleValidation();
});
$('guidance').oninput=scheduleValidation;
globalLoras.addEventListener('input',event=>{
 if(event.target.matches('input')){refreshInherited();scheduleValidation()}
});
function readScene(row){
  const name=row.querySelector('.sceneName').value.trim();
  const guidance=row.querySelector('.sceneGuidance').value.trim();
  const loras=readLoras(row);
  return {
   count:Number(row.querySelector('input[type=radio]:checked').value),
   enabled:row.enabled,
   prompt:row.querySelector('.positive').value,negative:row.querySelector('.exclude').value,
   ...(name?{name}:{}),
   ...(row.dataset.cover?{cover:row.dataset.cover}:{}),
   ...(row.controlDraft.length?{controls:row.controlDraft}:{}),
   ...(row.controlDraft.length&&row.querySelector('.sceneFit').checked?{control_fit:true}:{}),
   ...(guidance?{guidance}:{}),...(loras.length?{loras}:{})
  };
}
function promptData(){
 const global_loras=readLoras(globalLoras);
 const hires_loras=readLoras(hiresLoras);
 const scenes=sceneRows().map(readScene);
 return {...values(editorIds),...cardDeck.snapshot(),scenes,...(global_loras.length?{global_loras}:{}),
  ...(randomizeLoras.checked?{randomize_loras:true}:{}),...(hires_loras.length?{hires_loras}:{})};
}
function restoreDrafts(s){
 restoreFormats(s.size_pool);
 if(!s.scenes)return;
 cardDeck.restore(s);
 for(const id of editorIds)$(id).value=s[id]??'';
 promptTags.refresh(...editorIds);
 randomizeLoras.checked=s.randomize_loras===true;
 initLoras(globalLoras,s.global_loras||[]);
 initLoras(hiresLoras,s.hires_loras||[]);
 setScenes(s.scenes);
}
initLoras(globalLoras,[]);
initLoras(hiresLoras,[]);
initLoras(upscaleLoras,[]);
initLoras(plainLoras,[]);
initLoras(plainHiresLoras,[]);
initLoras(labHiresLoras,[]);
async function call(action,data={}, {queueOnly=false, label=''}={}){
 const starting=['start','lab/start','manual/start','upscale/start','video/start'].includes(action);
 if(starting&&!queueOnly&&host.queueHeld&&!host.willQueue&&!data.single){
  data={...data,start_if_empty:true};
 }
 if(['project/save','start'].includes(action)&&sceneProcessing())throw Error('Дождитесь обработки референса или обложки сцены.');
 if(['project/save','start'].includes(action)){
  for(const [i,row] of sceneRows().entries()){
   if(action==='start'&&!row.enabled)continue;
   const failed=row.controlDraft.find(c=>c.enabled&&!c.map);
   if(failed)throw Error('Сцена '+(i+1)+'. Набор '+failed.group+' · '+(failed.kind==='depth'?'Depth':'OpenPose')+'. Проверьте обработку или уберите фото.');
  }
 }
 if(['start','resume','lab/start','manual/start','upscale/start'].includes(action)){
  await engineSave;
  if($('engineSaveNote').classList.contains('problem'))throw Error('Сначала сохраните настройки ComfyUI.');
 }
 if(starting||action==='resume'){
  await host.saveSession();
 }
 const r=await fetch('/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Session':'TOKEN_HERE'},body:JSON.stringify({...data,project_id:host.projectId,tab_id:host.id,tab_name:[savedName,host.title,label].filter(Boolean).join(' · ')})});
 const s=await r.json(); if(!r.ok)throw Object.assign(Error(s.message),{rejected:true});
 const accepted=(s.task||s).accepted;
 if(accepted&&!queueOnly)host.notify((s.task||s).queue.current?.id===accepted.id?'Запуск · '+accepted.name:'В очереди · '+accepted.name);
 return s;
}
let revision='', savedForm='', savedName='', projectBusy=false;
const formFields=['w','h','count','steps','guidance','seed','batchMode',...hiresFields];
function projectForm(){
 return {...values(formFields),...promptData(),...formatData(),batchReplace:$('batchReplace').checked,
  batchOverride:$('batchOverride').value,enabled:$('batchMode').value==='hires'};
}
function dirty(){
 return savedForm!=='' && (savedForm!==JSON.stringify(projectForm()) || savedName!==$('projectName').value);
}
function projectMessage(text,error=false){
 $('projectStatus').textContent=text;
 $('projectStatus').classList.toggle('problem',error);
 if(error||text.startsWith('Сохранено в'))host.notify(text);
 syncShell();
}
let displayedProject='';
function projectControls(){
 syncShell();
 if(!projectBusy&&displayedProject!==host.projectId){
  displayedProject=host.projectId;
  cardDeck.reloadShelf();
  // Never paint a previous project's cached page while loading the next one.
  ++galleryVersion;
  groups=[];pictures=[];page=0;lastViewed='';savedScroll=0;galleryMode='all';
  $('galleryGrid').replaceChildren();$('galleryStatus').textContent='';
  $('plainRef').hidden=$('plainThumb').hidden=true;
  refreshCounts();renderTask();resetStage();
 }
 $('newProject').disabled=projectBusy||manualSending||pending;
 for(const id of ['galleryOpen','galleryRecent'])$(id).disabled=projectBusy;
 $('deleteProject').disabled=!host.projectId||projectBusy||manualSending||pending;
 for(const id of ['saveProject','copyProject','projectName'])$(id).disabled=projectBusy||manualSending||pending;
}
const engineValues=()=>values(['checkpoint','sampler','scheduler']);
let engineRev=0,engineSave=Promise.resolve(),lorasRev=0;
function engineMsg(message,error=false){
 $('engineNote').classList.toggle('problem',error);
 $('engineNote').textContent=message;
 $('engineOpen').classList.toggle('problem',error);
 $('engineOpen').title=error?message:'Настройки · '+$('checkpoint').value+' · '+$('sampler').value+' · '+$('scheduler').value;
}
function saveEngine(){
 const data=engineValues();
 const note=$('engineSaveNote');
 note.textContent='Сохранение…';
 engineSave=engineSave.then(()=>call('engine/save',data)).then(()=>{
  note.classList.remove('problem');note.textContent='Сохранено для новых вкладок.';
 }).catch(()=>{note.classList.add('problem');note.textContent='Не удалось сохранить настройки.'});
}
function selectItems(id,items,current){
 const box=$(id);
 box.replaceChildren(...items.map(s=>new Option(s,s)));
 if(current&&!items.includes(current))box.append(new Option(current+' · недоступно',current));
 box.value=current||items[0]||'';
 box.title=box.value;
}
function restoreEngine(data,{includeSampler=false}={}){
 if(includeSampler&&data.sampler)selectItems('sampler',[data.sampler],data.sampler);
 if(data.checkpoint)selectItems('checkpoint',[data.checkpoint],data.checkpoint);
 if(data.scheduler)selectItems('scheduler',[data.scheduler],data.scheduler);
}
let upscaleRevision=0;
async function refreshUpscalers(){
 const revision=++upscaleRevision;
 try{
  const {methods}=await call('engine/upscalers');
  if(revision!==upscaleRevision||!methods?.latent)return;
  const entries=Object.entries(methods);
  for(const field of document.querySelectorAll('select[data-upscaler]')){
   if(field.options.length===entries.length&&entries.every(([key,label],i)=>
    field.options[i].value===key&&field.options[i].text===label))continue;
   const saved=field.value;
   field.replaceChildren(...entries.map(([key,label])=>new Option(label,key)));
   restoreField(field,saved);
  }
 }catch{ /* Keep the last known list if the desktop server is unavailable. */ }
}
async function refreshEngine(retries=0){
 const rev=++engineRev;
 refreshUpscalers();
 $('steps').placeholder='28';$('guidance').placeholder='5';
 refresh();
 catalog=null;loadingLoras=false;lorasRev++;
 loraPanels().forEach(updateLoraPanel);
 engineMsg('Подключение к ComfyUI · 127.0.0.1:8188…');
 try{
  const c=await call('engine/info');
  if(rev!==engineRev)return;
  selectItems('checkpoint',c.checkpoints,$('checkpoint').value);
  selectItems('sampler',c.samplers,$('sampler').value);
  selectItems('scheduler',c.schedulers,$('scheduler').value);
  const ok=c.checkpoints.includes($('checkpoint').value)&&c.schedulers.includes($('scheduler').value)&&c.samplers.includes($('sampler').value);
  engineMsg(ok?'Подключено · '+c.device.replace(/^cuda:\d+ /,'').replace(/ : native$/,'')+' · 127.0.0.1:8188':'Проверьте доступность модели, сэмплера и Scheduler.',!ok);
  videoUI.ensureReady();
  loadLoras();
 }catch(e){
  if(rev!==engineRev)return;
  engineMsg(e.message,true);
  if(retries>0)setTimeout(()=>{if(rev===engineRev)refreshEngine(retries-1)},3000);
 }
}
function syncQualityPrompt(){
 const value=parent.readPref('qualityPrompt','');
 if($('qualityPrompt').value!==value)$('qualityPrompt').value=value;
}
$('qualityPrompt').oninput=e=>{
 parent.remember('qualityPrompt',e.target.value);
};
const openaiSettings=(()=>{
 const input=$('openaiKey'),status=$('openaiKeyStatus'),save=$('openaiSave'),forget=$('openaiForget');
 let version=0,writing=false;
 function note(text,error=false){
  status.textContent=text;
  status.classList.toggle('problem',error);
 }
 async function sync(action='access'){
  if(writing)return;
  const saving=action==='save-key';
  const token=saving?input.value.trim():'';
  if(saving&&!token){note('Введите ключ',true);input.focus();return}
  const current=++version;
  writing=action!=='access';
  if(writing)input.value='';
  input.disabled=writing;
  save.disabled=forget.disabled=true;
  note(writing?'Сохранение…':'Проверка…');
  try{
   const state=await call('prompt/openai/'+action,saving?{token}:{});
   if(current!==version)return;
   note(state.saved?'Ключ сохранён':state.env?'Из OPENAI_API_KEY':'Не задан');
   input.placeholder=state.saved?'Введите новый ключ для замены':'Введите API-ключ';
   save.textContent=state.saved?'Заменить':'Сохранить';
   forget.hidden=!state.saved;
  }catch(e){if(current===version)note(e.message,true)}
  finally{
   if(current===version)writing=input.disabled=save.disabled=forget.disabled=false;
  }
 }
 save.onclick=()=>sync('save-key');
 forget.onclick=()=>sync('forget-key');
 input.onkeydown=e=>{
  e.stopPropagation();
  if(e.key==='Enter'){e.preventDefault();save.click()}
 };
 $('engineDialog').addEventListener('close',()=>{input.value=''});
 return {sync};
})();
MOBILE_SHARE_JS
const engineDialog=$('engineDialog'),engineTabs=[...$('engineTabs').children];
function syncEnginePanel(){
 if(!engineDialog.open)return;
 parent.showSettingsUpdates($('engineUpdates'),!$('engineUpdates').hidden);
 if(!$('mobileShare').hidden)refreshMobileShare();
 if(!$('openaiKeys').hidden)openaiSettings.sync();
 if(!$('engineGeneration').hidden){
  syncQualityPrompt();
  if(!$('engineRefresh').disabled)refreshEngine();
 }
}
function selectEngineTab(tab){
 for(const button of engineTabs){
  button.setAttribute('aria-selected',String(button===tab));
  button.tabIndex=button===tab?0:-1;
 }
 for(const panel of engineDialog.querySelectorAll('[role=tabpanel]')){
  panel.hidden=panel.getAttribute('aria-labelledby')!==tab.id;
 }
 engineDialog.querySelector('.engineBody').scrollTop=0;
 tab.focus({preventScroll:true});
 tab.scrollIntoView({block:'nearest',inline:'nearest'});
 syncEnginePanel();
}
for(const tab of engineTabs)tab.onclick=()=>selectEngineTab(tab);
$('engineTabs').onkeydown=e=>{
 const i=engineTabs.indexOf(e.target),n=engineTabs.length;
 const next={ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n,Home:0,End:n-1}[e.key];
 if(i<0||next===undefined||e.altKey||e.ctrlKey||e.metaKey)return;
 e.preventDefault();e.stopPropagation();
 selectEngineTab(engineTabs[next]);
};
function openEngineSettings(id='engineGenerationTab'){
 engineDialog.showModal();
 selectEngineTab($(id));
}
$('engineOpen').onclick=()=>openEngineSettings();
$('engineClose').onclick=()=>engineDialog.close();
engineDialog.addEventListener('close',()=>parent.showSettingsUpdates($('engineUpdates'),false));
$('engineDialog').onclick=e=>{
 if(e.target!==$('engineDialog'))return;
 const r=e.target.getBoundingClientRect();
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
};
$('engineRefresh').onclick=refreshEngine;
for(const id of ['sampler','scheduler','checkpoint'])$(id).onchange=()=>{saveEngine();refreshEngine()};
function connection(){
 if(projectBusy)throw Error('Дождитесь открытия проекта.');
 return engineValues();
}
function bindProject(record){
 revision=record.revision;
 savedName=$('projectName').value=record.name;
}
function applyProject(record){
 const form=record.form;
 restoreDrafts(form);
 for(const id of formFields)restoreField($(id),form[id]??'');
 $('batchMode').value=form.batchMode||(form.enabled?'hires':'base');
 $('batchReplace').checked=!!form.batchReplace;
 $('batchOverride').value=form.batchOverride||'';
 promptTags.refresh('batchOverride');
 bindProject(record);
 savedForm=JSON.stringify(projectForm());
 refresh();refreshCounts();clearTimeout(timer);validatePrompts();
 projectMessage(host.projectId?'Проект открыт. Сохраните изменения перед выходом.':'Введите название и нажмите «Сохранить».');
}
async function newProject(){
 if(projectBusy)return;
 projectBusy=true;projectControls();
 try{
  await host.changeProject(async()=>{
   await call('project/new');
   return null;
  },'new');
 }catch(e){projectMessage(e.message,true)}
 finally{projectBusy=false;projectControls()}
}
async function saveProject(copy=false){
 if(projectBusy)return;
 let name=$('projectName').value.trim();
 if(copy){
  name=await host.ask('Название нового проекта','','Создать копию','folder',name?name+' — копия':'');
  if(!name)return;
 }
 if(!name){showProjects();$('projectName').focus();projectMessage('Введите название проекта.',true);return}
 const form=projectForm();
 projectBusy=true;projectControls();
 try{
  const previousProject=host.projectId;
  await host.changeProject(()=>call('project/save',{id:copy?'':host.projectId,copy_from:copy?host.projectId:'',revision,name,form}),'save');
  randomizerDefaults=false;
  savedForm=JSON.stringify(form);
  if(previousProject!==host.projectId)copyPreferences(previousProject);
  for(const id of randomizerFields)saveControlPref($(id));
  parent.remember(prefKey('sizePool'),form.size_pool);
  for(const panel of [globalLoras,hiresLoras])parent.remember(prefKey(panel.id),readLoras(panel));
  if(projectsDialog.open)projectsDialog.close();
  projectMessage('Сохранено в '+new Date().toLocaleTimeString('ru')+' · Промпты, сцены и параметры генерации');
 }catch(e){projectMessage(e.message,true)}
 finally{projectBusy=false;projectControls()}
}
$('newProject').onclick=newProject;
$('saveProject').onclick=async()=>{
 if(!host.projectId)return saveProject();
 if(projectBusy)return;
 const name=$('projectName').value.trim();
 if(!name){projectMessage('Введите название проекта.',true);return}
 if(name===savedName){projectsDialog.close();return}
 projectBusy=true;projectControls();
 try{
  // Renaming must not replace the saved template with this tab's working copy.
  await host.changeProject(()=>call('project/save',{id:host.projectId,revision,name,form:host.project.form}),'save');
  projectsDialog.close();
  host.notify('Проект переименован в «'+name+'».');
 }catch(e){projectMessage(e.message,true)}
 finally{projectBusy=false;projectControls()}
};
$('projectName').onkeydown=e=>{
 if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('saveProject').click()}
};
$('copyProject').onclick=()=>saveProject(true);
$('deleteProject').onclick=async()=>{
 if(!host.projectId||projectBusy)return;
 const id=host.projectId,rev=revision,name=savedName;
 const detail='Промпты, настройки и библиотека проекта станут недоступны. Созданные кадры перейдут в «Без проекта».'+
  (host.hasDrafts()?'\n\nНесохранённые изменения во всех вкладках тоже будут потеряны.':'');
 if(!await host.ask('Удалить проект «'+name+'»?',detail,'Удалить проект','trash'))return;
 if(projectBusy||host.projectId!==id||revision!==rev)return;
 projectBusy=true;projectControls();
 try{
  await host.changeProject(async()=>{
   await call('project/delete',{id,revision:rev});
   return null;
  },'delete');
  host.notify('Проект «'+name+'» удалён. Кадры доступны в «Без проекта».');
 }catch(e){projectMessage(e.message,true)}
 finally{projectBusy=false;projectControls()}
};
document.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.code==='KeyS'&&!$('taggerPage').open&&!$('libraryPanel').open&&!$('cropDialog').open&&!$('gallery').open&&!$('cardDialog').open){
  e.preventDefault();
  if($('studioProjects').open){$('saveProject').click();return}
  if($('engineDialog').open)return;
  if(!$('randomPanel').hidden)saveProject();
  else host.saveSession().then(()=>host.notify('Вкладки сохранены.'),
   e=>host.notify('Не удалось сохранить вкладки. '+e.message));
 }
});
function markChanges(){
 if(!savedForm||projectBusy)return;
 projectMessage(dirty()?'Есть несохранённые изменения · Ctrl+S для сохранения':
                host.projectId?'Изменений нет.':'Введите название и нажмите «Сохранить».');
}
document.addEventListener('input',e=>{
 if(!$('engineDialog').contains(e.target))markChanges();
});
function scheduleValidation(){
 ++version;clearTimeout(timer);timer=setTimeout(validatePrompts,350);
}
async function validatePrompts(){
 for(const id of editorIds)measure(id);
 const fallback=$('guidance').value||'авто';
 for(const field of $('sceneList').querySelectorAll('.sceneGuidance'))field.placeholder='Общее · '+fallback;
 const v=++version;
 for(const id of ['syntax','negError','castError','sceneError','globalLoraError'])$(id).textContent='';
 // A blank draft is valid to save. Generation still checks the cast and scenes.
 const data=promptData();
 if(!data.scenes.length||!data.characters_cards.length)return;
 try{
  await call('validate',data);
  if(v!==version)return;
  cardDeck.updateCount('characters');
 }catch(e){
  if(v!==version)return;
  const id=e.message.startsWith('Общие LoRA')?'globalLoraError':
           e.message.startsWith('Негативный')?'negError':e.message.startsWith('Список персонажей')?'castError':
           e.message.startsWith('Базовый')?'syntax':'sceneError';
  $(id).textContent=e.message;
 }finally{
  if(v===version)for(const [i,row] of sceneRows().entries()){
   const feedback=row.querySelector('.sceneFeedback'),err=$('sceneError').textContent;
   feedback.textContent=err.startsWith('Сцена '+(i+1)+'.')||err.startsWith('Сцена '+(i+1)+' ·')?err:'';
   feedback.classList.toggle('problem',!!feedback.textContent);
  }
 }
}
function countHint(field,seed){
 if(!field.validity.valid)return 'Введите целое число от 1 до 1000';
 if(field.valueAsNumber===1)return '';
 return seed===''?'У каждого кадра свой случайный Seed':'Первый Seed · '+seed+'   /   остальные случайные';
}
function refreshCounts(){
 const total=$('count').valueAsNumber;
 const left=sameProject(state)&&!state.cancelled?(state.total||0)-(state.done||0):0;
 $('amountHelp').textContent=countHint($('count'),$('seed').value);
 $('start').textContent=(left?'Новая генерация · ':'Запустить ')+($('count').validity.valid?total:'…');
 $('resume').textContent='Продолжить генерацию · '+left;
 $('test').hidden=total===1;
 for(const button of $('quickCounts').children){
  button.setAttribute('aria-pressed',String(Number(button.textContent)===total));
  button.disabled=false;
 }
}
for(const button of $('quickCounts').children){
 button.onclick=()=>{$('count').value=button.textContent;saveControlPref($('count'));refreshCounts();markChanges()};
}
let taskMeta={},taskQueue={},taskRevision=0,taskTimer;
function timeLabel(seconds){
 const t=Math.max(0,Math.floor(seconds||0)),two=n=>String(n).padStart(2,'0');
 return (t>=3600?Math.floor(t/3600)+':':'')+two(Math.floor(t/60)%60)+':'+two(t%60);
}
function showTask(){
 unfold($('task'));
 $('railDock').scrollTop=0;
}
function taskPicture(buttonId,figureId,picture,description){
 const button=$(buttonId),key=frameKey(picture);
 $(figureId).hidden=!key;
 if(button.dataset.key===key)return;
 button.dataset.key=key;button.replaceChildren();
 if(!picture)return;
 const img=new Image();img.alt=description;img.src=pictureUrl(picture);
 button.append(img);
 button.onclick=async()=>{
  await openGallery('all',false,key);
 };
}
function sameProject(source){return (source.project_id||'')===host.projectId}
function renderTask(){
 const local=sameProject(taskMeta);
 const m=local||taskMeta.busy||state.busy?taskMeta:{};
 const upscale=m.kind==='upscale',video=m.kind==='video',manual=m.kind==='manual'||video,lab=m.kind==='lab';
 const s=lab||manual||upscale?m:sameProject(state)||state.busy?state:{};
 const comparison=lab&&local&&m.job?.tab===host.id;
 if(comparison)updateComparison(taskMeta);
 const busy=!!s.busy,done=s.done||0,total=s.total||0,remaining=total-done;
 const phase=!total?'idle':busy?'busy':s.error?'error':s.cancelled?'cancelled':remaining?'paused':'done';
 const name=video?'Генерация видео':upscale?'Upscale':manual?(m.pass_number===2?'Обычная · Upscale':m.pass_number===1?'Обычная · первый проход':m.spec?'Обычная + Upscale':'Обычная генерация'):m.spec?'Генерация + Upscale':'Генерация';
 const fraction=total?Math.floor(done*100/total):0;
 const status={idle:'Нет активных задач',busy:s.cancelled?'Отменяю серию…':s.stop?'Завершаю кадр':'В работе',error:'Ошибка',cancelled:'Серия отменена',
               paused:upscale||lab||manual?'Остановлено':'На паузе',done:'Готово'}[phase];
 const text=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value};
 $('task').dataset.kind=m.kind||'';$('task').dataset.phase=phase;
 text('status',status);
 text('jumpLabel',total?'Задача · '+done+' / '+total:'Задача');
 $('taskIdle').hidden=!!total;$('taskBody').hidden=!total;
 text('taskName',lab?(m.hires_only?'Тест LoRA · Upscale':'Тест LoRA'):name);
 text('taskPercent',video&&busy?(m.live?.total?Math.round(m.live.done/m.live.total*100)+'%':'…'):fraction+'%');
 text('done',video?m.frames+' кадров · '+m.fps+' FPS':'Готово '+done+' из '+total);
 text('taskTime',(busy?'Прошло ':'Время ')+timeLabel(m.elapsed));
 $('progress').max=total||1;$('progress').value=done;
 if(video&&busy){
  if(m.live?.total){$('progress').max=m.live.total;$('progress').value=m.live.done}
  else $('progress').removeAttribute('value');
 }
 const live=m.live;
 $('taskFrame').hidden=!busy;
 text('taskFrameName',video?m.frames+' кадров · '+m.fps+' FPS':'Кадр '+Math.min(done+1,total)+' из '+total);
 const step=!!live?.total;
 text('taskStep',step?'Шаг '+live.done+' из '+live.total:'');
 $('frameProgress').hidden=!step;
 if(step){$('frameProgress').max=live.total;$('frameProgress').value=live.done}
 const stage=({encode:'Кодирование',denoise:'Доработка деталей',decode:'Декодирование',enhance:'Подготовка промпта',upscale:'Увеличение'})[live?.phase]||
             (video?'Генерация видео':m.hires_only?'Увеличение исходника':'Генерация изображения');
 text('taskDetail',[m.backend,live?.phase==='ComfyUI · Upscale'?'Upscale':stage,live?.eta?'До конца этапа ≈ '+timeLabel(live.eta):'',
   s.stop_at!=null&&s.stop_at<total&&!s.stop?'Автопауза после кадра '+s.stop_at:''].filter(Boolean).join(' · '));
 text('fail',s.error||'');
 $('pause').hidden=manual||upscale||lab||!busy;$('pause').disabled=!!s.stop;
 $('labStop').hidden=!(lab||manual)||!busy||remaining<=1;$('labStop').disabled=!!s.stop;
 $('resume').hidden=busy||state.cancelled||!sameProject(state)||!(state.total>state.done);
 $('cancelSeries').hidden=!taskQueue.current||taskQueue.current.kind==='video'||
   (taskQueue.paused&&!sameProject(state));
 $('cancelSeries').disabled=!!taskQueue.cancelling;
 $('labTask').hidden=$('repeatTask').hidden=!m.result;
 $('taskControls').hidden=Array.from($('taskControls').children).every(b=>b.hidden);
 text('galleryRecent',video?'Открыть видео ↗':'Галерея');
 $('folder').hidden=!m.series;
 text('path',upscale||manual||lab?'':state.folder||'');
 $('taskPictures').hidden=!m.source&&!m.result;
 text('sourceCaption',busy?'Текущий исходник':'Исходник');
 taskPicture('taskSource','sourceFigure',m.source,'Исходный кадр Upscale');

 text('sourceFile',m.source?.file||'');
 text('file',[m.result?.file,m.result&&m.dimensions].filter(Boolean).join(' · '));
}
function applyTask(snapshot){
 ++taskRevision;
 
 taskMeta=snapshot.meta;taskQueue=snapshot.queue;
 Object.assign(state,snapshot.generation);
 $('taskConnection').hidden=true;
 const active=state.busy;
 $('plainStart').disabled=$('labStart').disabled=manualSending;
 refreshPlainCount();refreshCounts();
 $('note').textContent='У каждого кадра свой seed';
 renderTask();videoUI.sync(snapshot.tab_clip);studioTask(snapshot);
 clearTimeout(taskTimer);
 taskTimer=setTimeout(poll,liveFrame?350:active||taskMeta.busy?900:4000);
}
function render(s){
 const {task,...base}=s;
 state=base;applyTask({...task,full:true});
}
async function execute(action,single=false){
 if(pending||(projectBusy&&action!=='state'))return;
 if(action==='start'||action==='resume'){
  const random=$('randomSize').checked;
  if(action==='start'&&random){
   if(!formatRows.some(r=>r.check.checked)){
    formatRows[0].check.focus();$('err').textContent='Отметьте хотя бы один формат.';return;
   }
   for(const {check,w,h} of formatRows)if(check.checked&&(!w.reportValidity()||!h.reportValidity()))return;
  }
  for(const id of action==='start'?[...fields,...($('batchMode').value!=='base'?hiresFields:[])]:[]){
   if(random&&(id==='w'||id==='h'))continue;
   if(!$(id).reportValidity())return;
  }

 }
 pending=true;projectControls();$('err').textContent='';
 try{
  const data=action==='start'||action==='resume'?{...connection(),single}:{};
  if(action==='start'){
   Object.assign(data,values(['w','h','steps','guidance','seed',...hiresFields]),promptData(),formatData(),
    {count:$('count').valueAsNumber,mode:$('batchMode').value});
   if(data.mode==='upscale')Object.assign(data,{replace_loras:$('batchReplace').checked,refine_prompt:$('batchOverride').value});
  }
  if(action==='pause')data.job_id=taskMeta.job?.id;
  const s=await call(action,data);
  if(action==='state' && host.first && s.total && sameProject(s)){
   restoreDrafts(s);$('count').value=s.total;
   [$('w').value,$('h').value]=s.options.size.split('x');
   for(const id of ['steps','guidance'])$(id).value=s.options[id]??'';
   const hs=s.options.upscale||s.options.hires;
   $('batchMode').value=s.options.upscale?'upscale':hs?'hires':'base';
   $('seed').value=s.seed??'';
   $('batchReplace').checked=!!s.replace_loras;
   $('batchOverride').value=s.refine_prompt||'';
   promptTags.refresh('batchOverride');
   if(hs){
    $('scale').value=hs.scale;$('denoise').value=hs.denoise;
    $('refine').value=hs.steps??'';restoreField($('upscaler'),hs.upscaler??'');
   }
   refresh();
  }
  render(s);
  if(action==='start'||action==='resume')showTask();
 }catch(e){$('err').textContent=e.message}
 finally{pending=false;projectControls();syncShell()}
}
for(const id of editorIds)$(id).oninput=()=>{
 measure(id);scheduleValidation();
};
$('count').oninput=$('seed').oninput=refreshCounts;
$('test').onclick=()=>execute('start',true);
for(const id of ['start','pause','resume','folder'])$(id).onclick=()=>execute(id);
$('cancelSeries').onclick=async()=>{
 const job=taskQueue.current;
 if(!job||!await host.ask('Отменить серию «'+job.name+'»?','Готовые кадры сохранятся. Продолжить серию будет нельзя.','Отменить серию'))return;
 $('cancelSeries').disabled=true;
 try{applyTask(await call('queue/cancel',{id:job.id}))}
 catch(e){$('fail').textContent=e.message;$('cancelSeries').disabled=false}
};
async function poll(){
 if(!host.active())return;
 const revision=taskRevision;
 try{
  const task=await call('task');
  if(revision===taskRevision)applyTask(task);
 }catch(e){
  if(revision!==taskRevision)return;
  $('taskConnection').hidden=false;
  taskTimer=setTimeout(poll,2300);
 }
}
let groups=[],pictures=[],page=0,currentIndex=0,detailVersion=0;
let galleryMode='all',galleryVersion=0,pictureBusy=false;
let pageSize=1;
const frameKey=p=>p?p.series+'/'+p.file:'';
let upscaleTarget=null,upscaleSending=false;
let selectingUpscale=false;
const selectedUpscales=new Set();
const galleryPageFrames=()=>pictures.slice(page*pageSize,(page+1)*pageSize);
function updateSelection(){
 const allowed=galleryMode!=='trash'&&!$('gallery').dataset.pick;
 const count=selectedUpscales.size,active=allowed&&selectingUpscale;
 const button=$('galleryUpscale');
 button.hidden=!allowed;
 button.disabled=pictureBusy||$('reloadGallery').disabled||!pictures.length||active&&!count;
 button.textContent=active?'Upscale · '+count:'Upscale';
 button.title=active?'Настроить увеличение выбранных кадров':'Выбрать кадры для увеличения';
 $('upscalePage').hidden=$('cancelSelection').hidden=!active;
 $('reloadGallery').hidden=$('closeGallery').hidden=active;
 if(!active)return;
 const all=galleryPageFrames().every(p=>selectedUpscales.has(frameKey(p)));
 $('upscalePage').textContent=all?'Снять со страницы':'Выбрать страницу';
 $('galleryStatus').textContent=count?'Выбрано кадров · '+count:'Нажмите на кадры для увеличения';
 for(const card of $('galleryGrid').children){
  const picture=pictures[Number(card.dataset.index)];
  card.querySelector('.thumb').setAttribute('aria-pressed',String(selectedUpscales.has(frameKey(picture))));
 }
}
function setSelectingUpscale(on){
 selectingUpscale=on;
 selectedUpscales.clear();
 if($('gallery').open)drawGallery(true);
 else updateSelection();
}
$('galleryUpscale').onclick=()=>{
 if(!selectingUpscale){setSelectingUpscale(true);return}
 openUpscale(pictures.filter(p=>selectedUpscales.has(frameKey(p))),'selection');
};
$('cancelSelection').onclick=()=>setSelectingUpscale(false);
$('upscalePage').onclick=()=>{
 const keys=galleryPageFrames().map(frameKey);
 const clear=keys.every(key=>selectedUpscales.has(key));
 for(const key of keys)clear?selectedUpscales.delete(key):selectedUpscales.add(key);
 updateSelection();
};
$('gallery').oncancel=e=>{
 if(selectingUpscale){e.preventDefault();setSelectingUpscale(false)}
};
function updateUpscaleSize(){
 const img=$('upscaleImage'),w=img.naturalWidth,h=img.naturalHeight;
 const scale=Math.min($('upscale-scale').valueAsNumber,2048/Math.max(w,h));
 const target=n=>Math.round(n*scale/16)*16;
 $('upscaleSize').textContent=!w||!h||!Number.isFinite(scale)?'':Math.max(w,h)>=2048?
  'Достигнут предел Upscale в 2048 пикселей.':w+' × '+h+' → '+target(w)+' × '+target(h);
}
$('upscaleImage').onload=updateUpscaleSize;
$('upscale-scale').oninput=updateUpscaleSize;
function showUpscaleItem(index){
 const {items,origin}=upscaleTarget;
 const p=items[index];
 upscaleTarget.index=index;
 $('upscaleSize').textContent='';$('upscaleImage').src=pictureUrl(p);
 $('upscaleCaption').textContent='Кадр '+p.number+' · Seed '+seedOf(p);
 $('upscaleBrowse').hidden=items.length===1;
 $('upscalePosition').textContent=(index+1)+' из '+items.length;
 $('upscalePrev').disabled=index===0;
 $('upscaleNext').disabled=index===items.length-1;
 $('upscaleHint').textContent=items.length>1?'Настройки применятся ко всем выбранным кадрам. Оригиналы останутся в галерее.':'Увеличенная копия появится в галерее. Оригинал сохранится.';
 $('runUpscale').textContent=origin==='selection'?'В очередь · '+items.length:host.willQueue?'В очередь':'Запустить Upscale';
}
$('upscalePrev').onclick=()=>showUpscaleItem(upscaleTarget.index-1);
$('upscaleNext').onclick=()=>showUpscaleItem(upscaleTarget.index+1);
function openUpscale(input,origin='preview'){
 const items=Array.isArray(input)?input:[input];
 if(!items[0]||$('upscaleDialog').open||upscaleSending)return;
 upscaleTarget={items:items.map(({series,file,number})=>({series,file,number:number??frameIndex+1})),origin};
 const entries=readLoras(hiresLoras);
 initLoras(upscaleLoras,entries);
 upscaleLoras.querySelector('details').open=entries.length>0;
 for(const id of ['scale','denoise','refine'])$('upscale-'+id).value=parent.readPref('upscale-'+id,$(id).value);
 if(!$('upscale-denoise').validity.valid)$('upscale-denoise').value='0.25';
 const method=parent.readPref('upscale-upscaler',$('upscaler').value);
 restoreField($('upscale-upscaler'),method);
 $('upscaleError').textContent='';
 showUpscaleItem(0);
 $('upscaleDialog').showModal();
}
$('upscaleDialog').oncancel=e=>{if(upscaleSending)e.preventDefault()};
$('cancelUpscale').onclick=()=>$('upscaleDialog').close();
$('upscaleDialog').onclose=()=>{upscaleTarget=null;$('upscaleImage').removeAttribute('src');syncShell()};
$('upscaleForm').onsubmit=async event=>{
 event.preventDefault();
 if(!upscaleTarget||upscaleSending)return;
 upscaleSending=true;$('upscaleForm').inert=true;$('upscaleError').textContent='';
 const target=upscaleTarget;
 const batch=target.origin==='selection';
 const remaining=new Set(target.items);
 let failure='',started=false;
 try{
  const spec={...connection(),...Object.fromEntries(hiresFields.map(id=>[id,$('upscale-'+id).value]))};
  spec.hires_loras=readLoras(upscaleLoras);
  // Submit in display order. Only unaccepted frames remain selected after a partial failure.
  for(const [i,p] of target.items.entries()){
   if(batch)$('runUpscale').textContent='Добавление · '+(i+1)+' из '+target.items.length;
   try{
    const result=await call('upscale/start',{...spec,series:p.series,file:p.file},
     {queueOnly:batch,label:batch?'№ '+p.number:''});
    remaining.delete(p);
    selectedUpscales.delete(frameKey(p));
    started ||= result.queue.current?.id===result.accepted.id;
    applyTask(result);
   }catch(e){
    failure ||= (batch?'Кадр '+p.number+'. ':'')+e.message;
    if(!e.rejected||!batch||e.message.includes('Очередь заполнена'))break;
   }
  }
 }catch(e){failure=e.message}
 finally{upscaleSending=false;$('upscaleForm').inert=false}
 const accepted=target.items.length-remaining.size;
 if(remaining.size){
  target.items=[...remaining];
  showUpscaleItem(0);
  $('upscaleError').textContent=(accepted?'Добавлено · '+accepted+'. Осталось · '+remaining.size+'. ':'')+failure;
  if(batch)updateSelection();
  return;
 }
 $('upscaleDialog').close();
 if(batch){
  setSelectingUpscale(false);
  $('galleryStatus').textContent='Добавлено в очередь Upscale · '+accepted;
  host.notify('Добавлено в очередь Upscale · '+accepted);
 }else if(target.origin==='preview'){
  if(started)followGeneration();
  showTask();
 }
};
let lastViewed='',savedScroll=0,undoTimer,hintTimer;
function galleryFrames(groups,trash=false){
 // Series can overlap. Sort all frames together before paginating or filtering.
 return groups.flatMap(g=>g.files.map(file=>({
  series:g.series,file,trash,created:g.created?.[file],favorite:g.favorites instanceof Set&&g.favorites.has(file)
 }))).sort((a,b)=>(b.created??0)-(a.created??0));
}
function frameDate(p){
 if(!Number.isFinite(p.created))return p.series.slice(0,10)+' '+p.series.slice(11,19).replaceAll('-',':');
 const date=new Date(p.created*1000),two=n=>String(n).padStart(2,'0');
 return date.getFullYear()+'-'+two(date.getMonth()+1)+'-'+two(date.getDate())+' '+
  two(date.getHours())+':'+two(date.getMinutes())+':'+two(date.getSeconds());
}
const pictureUrl=p=>(p.trash?'/trash/':'/gallery/')+'TOKEN_HERE/'+p.series+'/'+p.file;
function pictureButton(icon,label,action,picture,compact){
 const btn=document.createElement('button');
 btn.type='button';btn.title=label;
 btn.setAttribute('aria-label',compact?label+' · кадр '+picture.number:label);
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 const use=document.createElementNS(svg.namespaceURI,'use');
 use.setAttribute('href','#icon-'+icon);svg.setAttribute('aria-hidden','true');
 svg.append(use);btn.append(svg);
 btn.dataset.action=action;
 if(!compact){
  const caption=document.createElement('span');
  caption.textContent=action==='favorite'&&picture.favorite?'В избранном':label;
  btn.append(caption);
  if(action==='favorite'||action==='trash'){
   const key=action==='favorite'?'F':'Delete';
   btn.setAttribute('aria-keyshortcuts',key);
   btn.title=label+' ('+key+')';
  }
 }
 if(action==='favorite'){
  btn.className='starred';btn.setAttribute('aria-pressed',String(picture.favorite));
 }else if(action==='trash'||action==='erase')btn.className='danger';
 btn.onclick=()=>action==='video'?videoUI.fromPicture(picture):['repeat','lab'].includes(action)?loadRecipe(picture,action==='lab'):changePicture(picture,action,btn);
 return btn;
}
function pictureActions(picture,compact){
 const repeat=pictureButton('repeat','Повторить','repeat',picture,compact);
 repeat.title='Повторить с изменениями в обычной генерации';
 const lab=pictureButton('lab','В тест LoRA','lab',picture,compact);
 if(picture.trash){
  const buttons=[repeat,lab,pictureButton('restore','Восстановить','restore',picture,compact)];
  if(!compact)buttons.push(pictureButton('trash','Удалить навсегда','erase',picture,false));
  return buttons;
 }
 const buttons=[repeat,lab,pictureButton('star',picture.favorite?'Убрать из избранного':'В избранное','favorite',picture,compact),
                pictureButton('trash','В корзину','trash',picture,compact)];
 if(!compact){
  const upscale=document.createElement('button'),label=document.createElement('span');
  upscale.type='button';upscale.title=label.textContent='Upscale';
  upscale.setAttribute('aria-haspopup','dialog');
  upscale.append(host.icon('expand'),label);
  upscale.onclick=()=>openUpscale(picture,'detail');
  buttons.splice(2,0,pictureButton('film','В видео','video',picture,false),upscale);
 }
 return buttons;
}
function updateTrashButton(){
 const button=$('emptyTrash');
 button.hidden=galleryMode!=='trash';
 button.disabled=button.hidden||pictureBusy||$('reloadGallery').disabled||!groups.some(g=>g.files.length);
}
function sizeGallery(){
 const grid=$('galleryGrid');
 if(!$('gallery').open||!grid.clientWidth)return false;
 const css=getComputedStyle(grid);
 const tracks=css.gridTemplateColumns.split(' ');
 const columns=tracks.length;
 const gap=parseFloat(css.rowGap);
 const height=grid.clientHeight-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom);
 // Fit whole rows into the space left by the filters and footer, including captions.
 const rowHeight=Math.max(150,parseFloat(tracks[0])+16);
 const rows=Math.max(1,Math.round((height+gap)/(rowHeight+gap)));
 grid.style.setProperty('--rows',String(rows));
 const capacity=columns*rows;
 if(capacity===pageSize)return false;
 const first=page*pageSize;
 const selected=pictures.findIndex(p=>frameKey(p)===lastViewed);
 const anchor=selected>=first&&selected<first+pageSize?selected:first;
 pageSize=capacity;
 page=Math.floor(anchor/pageSize);
 return true;
}
new ResizeObserver(()=>{
 if($('reloadGallery').disabled||!$('gallery').open)return;
 const focused=document.activeElement.closest('#galleryGrid [data-index]');
 if(!sizeGallery())return;
 drawGallery(true);
 if(focused&&!$('detail').open)revealFrame(Number(focused.dataset.index));
}).observe($('galleryGrid'));
function drawGallery(keepScroll=false){
 updateTrashButton();
 sizeGallery();
 const scroll=keepScroll?$('gallery').scrollTop:0;
 const pages=Math.ceil(pictures.length/pageSize);
 $('galleryPager').hidden=pages<2;
 page=Math.max(0,Math.min(page,pages-1));
 $('galleryPage').textContent=pages?(page+1)+' / '+pages:'0 / 0';
 $('pageBack').disabled=page===0;$('pageNext').disabled=page+1>=pages;
 const empty=galleryMode==='favorites'?'В избранном пока нет кадров. Нажмите звезду на изображении.':
  galleryMode==='trash'?'Корзина пуста.':'В галерее пока нет кадров.';
 $('galleryStatus').textContent=pictures.length?'Кадров — '+pictures.length+(galleryMode==='trash'?
  ' · Кадры вернутся в галерею вместе с промптами. Очистка затрагивает только текущий проект.':' · Сначала новые'):empty;
 const tiles=pictures.slice(page*pageSize,(page+1)*pageSize).map((picture,i)=>{
  const card=document.createElement('div'),tools=document.createElement('div');
  card.className='galleryCard';tools.className='tileActions';
  const tile=document.createElement('button'),img=new Image(),caption=document.createElement('span');
  tile.className='thumb';tile.type='button';
  if(frameKey(picture)===lastViewed)tile.setAttribute('aria-current','true');
  img.loading='lazy';img.decoding='async';img.alt='Кадр № '+picture.number;
  img.src=pictureUrl(picture);
  const stamp=frameDate(picture);
  const date=stamp.slice(8,10)+'.'+stamp.slice(5,7)+' '+stamp.slice(11,16);
  caption.textContent='#'+picture.number+' · '+date;
  tile.title=stamp;
  tile.append(img,caption);
  const index=page*pageSize+i;
  card.dataset.index=String(index);
  if(selectingUpscale){
   const key=frameKey(picture);
   tile.title='Выбрать кадр № '+picture.number;
   tile.onclick=()=>{
    if(selectedUpscales.has(key))selectedUpscales.delete(key);else selectedUpscales.add(key);
    updateSelection();
   };
   card.append(tile);
  }else{
   tile.onclick=()=>$('gallery').dataset.pick==='video'?videoUI.fromPicture(picture):$('gallery').dataset.pick==='lab'?loadRecipe(picture,true,true):viewFrame(index);
   tools.append(...pictureActions(picture,true));card.append(tile,tools);
  }
  return card;
 });
 $('galleryGrid').replaceChildren(...tiles);
 updateSelection();
 $('gallery').scrollTop=scroll;savedScroll=$('gallery').scrollTop;
}
function filterGallery(keepPosition=false){
 pictures=galleryFrames(groups,galleryMode==='trash').filter(p=>galleryMode!=='favorites'||p.favorite);
 pictures.forEach((picture,i)=>picture.number=i+1);
 if(!keepPosition)page=0;
 drawGallery(keepPosition);
}
async function openGallery(mode='all',keep=false,preview=''){
 if(pictureBusy||projectBusy)return;
 if(selectingUpscale)setSelectingUpscale(false);
 clearUndo();
 const scroll=$('gallery').open?$('gallery').scrollTop:savedScroll;
 const version=++galleryVersion;
 if(!$('gallery').open)$('gallery').showModal();
 $('galleryStatus').textContent='Загружаю кадры…';
 $('reloadGallery').disabled=true;
 updateTrashButton();
 try{
  const result=await call('gallery',{mode,trash:mode==='trash'});
  if(version!==galleryVersion||!$('gallery').open)return;
  groups=result.groups.map(g=>({...g,favorites:new Set(g.favorites)}));
  galleryMode=mode;
  for(const button of $('galleryModes').children)button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
  filterGallery(keep);
  if(keep){$('gallery').scrollTop=scroll;savedScroll=$('gallery').scrollTop}
  if(preview){
   const index=pictures.findIndex(p=>frameKey(p)===preview);
   if(index<0){$('galleryStatus').textContent='Кадр больше недоступен. Обновите предпросмотр.';return}
   $('reloadGallery').disabled=false;
   await viewFrame(index);
  }
 }catch(e){if(version===galleryVersion)$('galleryStatus').textContent=e.message}
 finally{if(version===galleryVersion){$('reloadGallery').disabled=false;updateTrashButton();updateSelection()}}
}
async function emptyTrash(){
 if(galleryMode!=='trash'||$('emptyTrash').disabled)return;
 pictureBusy=true;updateTrashButton();
 let message='';
 try{
  const {count,token}=await call('trash/summary');
  if(!$('gallery').open)return;
  if(count){
   if(!await host.ask('Очистить корзину проекта?','Из общей корзины будут навсегда удалены '+count+' '+frameUnit(count)+' и файлы промптов.','Очистить корзину','trash'))return;
   $('galleryStatus').textContent='Очищаю корзину…';
   const {removed,failed}=await call('trash/empty',{confirm:token});
   message='Удалено кадров — '+removed+'.'+(failed?' Не удалось полностью удалить — '+failed+'. Проверьте доступ к файлам.':'');
  }
 }catch(e){message=e.message}
 finally{pictureBusy=false;updateTrashButton()}
 if(!$('gallery').open)return;
 await openGallery('trash');
 if(message&&galleryMode==='trash')$('galleryStatus').textContent=message+' '+$('galleryStatus').textContent;
}
function clearUndo(){
 clearTimeout(undoTimer);$('undoBar').hidden=true;$('undoTrash').onclick=null;
}
function placeUndo(){
 const host=$('detail').open?$('stage'):$('gallery');
 if($('undoBar').parentElement!==host)host.append($('undoBar'));
}
function offerUndo(picture,restorePreview){
 clearUndo();
 if(restorePreview)$('canvasArea').append($('undoBar'));
 else placeUndo();
 $('undoText').textContent='Кадр № '+picture.number+' в корзине';
 $('undoBar').hidden=false;
 $('undoTrash').onclick=restorePreview||(()=>changePicture(picture,'undo',$('undoTrash')));
 undoTimer=setTimeout(clearUndo,8000);
}
function frameMessage(message){
 clearTimeout(hintTimer);$('frameHint').textContent=message;
 if(message)hintTimer=setTimeout(()=>$('frameHint').textContent='',3500);
}
async function changePicture(picture,action,button){
 if(pictureBusy||$('reloadGallery').disabled)return;
 const hadFocus=document.activeElement===button;
 const oldIndex=pictures.indexOf(picture);
 const number=picture.number;
 if(action==='erase'&&!await host.ask('Удалить кадр № '+number+' навсегда?','Файл промпта тоже будет удалён. Отменить удаление будет нельзя.','Удалить навсегда','trash'))return;
 const request={series:picture.series,file:picture.file};
 if(action==='erase')request.confirm=picture.file;
 if(action==='favorite')request.favorite=!picture.favorite;
 pictureBusy=true;button.disabled=true;updateTrashButton();
 try{
  const result=await call('picture/'+(action==='undo'?'restore':action),request);
  const g=groups.find(group=>group.series===picture.series);
  const shown=$('detail').open?pictures[currentIndex]:null;
  if(action==='undo'){
   clearUndo();
   if(!g.files.includes(picture.file))g.files.push(picture.file);
   g.files.sort().reverse();
   lastViewed=frameKey(picture);
  }else if(action==='favorite'){
   if(result.favorite)g.favorites.add(picture.file);else g.favorites.delete(picture.file);
   if(galleryMode!=='favorites'){
    const index=pictures.findIndex(p=>p.series===picture.series&&p.file===picture.file);
    if(index>=0){
     const item=pictures[index];item.favorite=result.favorite;
     const actions=$('galleryGrid').querySelector('[data-index="'+index+'"] .tileActions');
     if(actions)actions.replaceChildren(...pictureActions(item,true));
     if($('detail').open&&currentIndex===index)$('frameActions').replaceChildren(...pictureActions(item,false));
     if(hadFocus&&currentIndex===index&&$('detail').open)$('frameActions').firstElementChild.focus();
     else if(hadFocus&&actions&&!$('detail').open)actions.firstElementChild.focus({preventScroll:true});
    }
    return;
   }
  }else{
   g.files=g.files.filter(file=>file!==picture.file);
  }
  filterGallery(true);
  const restored=action==='undo'?pictures.findIndex(p=>frameKey(p)===frameKey(picture)):-1;
  if(shown&&$('detail').open){
   const same=pictures.findIndex(p=>p.series===shown.series&&p.file===shown.file);
   if(pictures.length){
    viewFrame(restored>=0?restored:same>=0?same:Math.min(currentIndex,pictures.length-1));
    if(hadFocus)$('frameSurface').focus({preventScroll:true});
   }else{lastViewed='';$('detail').close()}
  }else if(restored>=0){
   revealFrame(restored);
  }else if(hadFocus&&oldIndex>=0&&pictures.length){
   revealFrame(Math.min(oldIndex,pictures.length-1));
  }
  if(action==='trash')offerUndo(picture);
  if(action!=='favorite'&&!pending){
   clearTimeout(taskTimer);poll();
  }
 }catch(e){if($('detail').open)frameMessage(e.message);else $('galleryStatus').textContent=e.message}
 finally{pictureBusy=false;button.disabled=false;updateTrashButton();updateSelection()}
}
const viewer=$('frameViewer'),surface=$('frameSurface'),frame=$('fullFrame');
let zoom=1,drag=null,dragged=false,swipe=null;
function zoomFrame(scale,point){
 const box=viewer.getBoundingClientRect();
 const x=point?point.clientX-box.left:viewer.clientWidth/2;
 const y=point?point.clientY-box.top:viewer.clientHeight/2;
 const old=surface.getBoundingClientRect();
 // Ignore the margins around a fitted portrait or landscape image.
 const ratio=frame.naturalWidth/(frame.naturalHeight||1);
 const width=Math.min(old.width,old.height*ratio);
 const height=width/(ratio||1);
 const fx=width ? .5+(box.left+x-old.left-old.width/2)/width : .5;
 const fy=height ? .5+(box.top+y-old.top-old.height/2)/height : .5;
 zoom=frame.naturalWidth?Math.max(1,Math.min(5,scale)):1;
 surface.classList.toggle('zoomed',zoom>1);
 surface.style.width=surface.style.height='';
 if(zoom>1){
  const fit=Math.min(viewer.clientWidth/frame.naturalWidth,viewer.clientHeight/frame.naturalHeight);
  surface.style.width=Math.round(frame.naturalWidth*fit*zoom)+'px';
  surface.style.height=Math.round(frame.naturalHeight*fit*zoom)+'px';
  viewer.scrollLeft=surface.offsetWidth*fx-x;
  viewer.scrollTop=surface.offsetHeight*fy-y;
 }
 $('zoomReset').textContent=Math.round(zoom*100)+'%';
 $('zoomOut').disabled=zoom<=1;$('zoomIn').disabled=zoom>=5;
 surface.setAttribute('aria-label',zoom===1?'Увеличить изображение':'Вернуть изображение к размеру окна');
}
function togglePanel(button,panel){
 panel.hidden=!panel.hidden;
 if(panel===$('frameInfo')&&panel.hidden)setFrameDetails(false);
 button.setAttribute('aria-expanded',String(!panel.hidden));
 parent.remember('hidden.'+panel.id,panel.hidden);
 if(panel===$('filmstrip'))updateStrip();
 zoomFrame(zoom);
}
$('togglePrompt').onclick=()=>togglePanel($('togglePrompt'),$('frameInfo'));
$('hidePrompt').onclick=()=>{$('togglePrompt').click();$('togglePrompt').focus()};
$('toggleStrip').onclick=()=>togglePanel($('toggleStrip'),$('filmstrip'));
$('zoomIn').onclick=()=>zoomFrame(zoom*1.25);
$('zoomOut').onclick=()=>zoomFrame(zoom/1.25);
$('zoomReset').onclick=()=>zoomFrame(1);
surface.onclick=e=>{
 if(dragged&&e.detail)return;
 zoomFrame(zoom>1?1:2,e.detail?e:null);
};
viewer.addEventListener('wheel',e=>{
 if(e.ctrlKey||!e.deltaY)return;
 e.preventDefault();
 zoomFrame(zoom*(e.deltaY<0?1.25:.8),e);
},{passive:false});
surface.onpointerdown=e=>{
 dragged=false;
 swipe=zoom===1&&e.pointerType==='touch'&&e.isPrimary?{x:e.clientX,y:e.clientY,id:e.pointerId}:null;
 if(zoom===1||e.pointerType==='touch'||e.button!==0)return;
 drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:viewer.scrollLeft,top:viewer.scrollTop};
 surface.setPointerCapture(e.pointerId);
};
surface.onpointermove=e=>{
 if(!drag||drag.id!==e.pointerId)return;
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
 if(!dragged&&Math.hypot(dx,dy)<4)return;
 dragged=true;surface.classList.add('dragging');
 viewer.scrollLeft=drag.left-dx;viewer.scrollTop=drag.top-dy;
};
surface.onlostpointercapture=()=>{drag=null;surface.classList.remove('dragging')};
surface.onpointercancel=()=>{swipe=null};
surface.onpointerup=e=>{
 if(!swipe||swipe.id!==e.pointerId)return;
 const dx=e.clientX-swipe.x,dy=e.clientY-swipe.y;
 swipe=null;
 if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5){
  dragged=true;stepFrame(dx<0?1:-1);
 }
};
window.addEventListener('resize',()=>{if($('detail').open){zoomFrame(zoom);updateStrip()}});
function stepFrame(direction){
 const n=pictures.length;
 if(n>1)viewFrame((currentIndex+direction+n)%n);
}
function updateStrip(){
 const strip=$('filmstrip');
 if(strip.hidden)return;
 // Bound the number of full-size source files retained when browsing a long series.
 const first=Math.max(0,Math.min(currentIndex-6,pictures.length-13));
 const nearby=pictures.slice(first,first+13);
 const keys=new Set(nearby.map(frameKey));
 for(const b of Array.from(strip.children))if(!keys.has(b.dataset.key))b.remove();
 nearby.forEach((p,i)=>{
  const index=first+i,key=frameKey(p);
  let b=strip.children[i];
  if(b?.dataset.key!==key){
   const img=new Image();img.alt='';img.decoding='async';img.src=pictureUrl(p);
   const next=document.createElement('button');next.type='button';next.dataset.key=key;
   next.append(img);strip.insertBefore(next,b||null);b=next;
  }
  b.onclick=()=>viewFrame(index);
  b.setAttribute('aria-label','Перейти к изображению '+(index+1)+' из '+pictures.length);
  b.setAttribute('aria-current',String(index===currentIndex));
 });
 const active=strip.children[currentIndex-first];
 if(active)strip.scrollLeft=active.offsetLeft-strip.offsetLeft-(strip.clientWidth-active.offsetWidth)/2;
}
function revealFrame(index){
 if(!pictures[index]||!$('gallery').open)return;
 const nextPage=Math.floor(index/pageSize);
 if(page!==nextPage){page=nextPage;drawGallery()}
 const grid=$('galleryGrid'),tile=grid.querySelector('[data-index="'+index+'"] .thumb');
 if(!tile)return;
 grid.querySelector('.thumb[aria-current]')?.removeAttribute('aria-current');
 tile.setAttribute('aria-current','true');tile.focus({preventScroll:true});
 const box=tile.getBoundingClientRect(),gallery=$('gallery');
 const top=Math.max(gallery.getBoundingClientRect().top,gallery.querySelector('.galleryHead').getBoundingClientRect().bottom)+7;
 const bottom=gallery.getBoundingClientRect().bottom-8;
 if(box.top<top||box.bottom>bottom)gallery.scrollTop+=(box.top+box.bottom-top-bottom)/2;
}
function setFrameDetails(open){
 $('frameDetails').hidden=!open;
 $('frameDetailsToggle').setAttribute('aria-expanded',String(open));
 $('frameInfo').scrollTop=0;
}
$('frameDetailsToggle').onclick=()=>setFrameDetails($('frameDetails').hidden);
function renderFrameMeta(picture,item){
 const panel=$('frameMeta');
 panel.replaceChildren();
 function group(title,entries){
  const list=document.createElement('dl');
  for(const [label,value,style] of entries){
   if(value==null||value==='')continue;
   const term=document.createElement('dt'),data=document.createElement('dd');
   if(style)term.className=style;
   term.textContent=label;data.textContent=value;list.append(term,data);
  }
  if(!list.childElementCount)return;
  if(title){
   const heading=document.createElement('h3');
   heading.textContent=title;panel.append(heading);
  }
  panel.append(list);
 }
 function settings(title,s,extra=[],noLoras=false){
  const size=typeof s.size==='string'?s.size.replace('x',' × '):null;
  group(title,[...extra,['Режим',s.mode],['Чекпоинт',s.checkpoint||s.model,'modelName'],['Сэмплер',s.sampler],
   ['Scheduler',s.scheduler],['Шаги',s.steps],['CFG',s.guidance],['Seed',s.seed],
   [s.upscale?'До Upscale':'Разрешение',size],['LoRA',noLoras?'Нет':null],
   ['Персонажи',s.cast],['Сцена',s.scene],['Окружение',s.environment]]);
  const u=s.upscale;
  if(u)group('Upscale',[['Метод',u.upscaler],['Масштаб',u.scale!=null?'× '+u.scale:null],['Шаги',u.steps],['Denoise',u.denoise]]);
  for(const c of s.controls||[]){
   const passes=[c.first&&'Первый',c.hires&&'Upscale'].filter(Boolean).join(', ');
   group('ControlNet',[['Набор',s.control_set],['Тип',c.kind],['Модель',c.model,'modelName'],['Детектор',c.detector],
    ['Проход',passes],['Сила',c.strength],['Диапазон',c.start!=null&&c.end!=null?c.start+'–'+c.end+'%':null]]);
  }
 }
 const seed=picture.file.split('.')[0].split('_')[1];
 const actual=frame.naturalWidth?frame.naturalWidth+' × '+frame.naturalHeight:null;
 const s=item?.settings||{seed};
 const extra=[['Создан',frameDate(picture)]];
 if(frame.naturalWidth+'x'+frame.naturalHeight!==s.size||s.upscale)extra.push(['Размер кадра',actual]);
 const noLoras=item?.first_loras?.length===0&&(!Object.hasOwn(item,'hires_loras')||item.hires_loras?.length===0);
 settings('',s,extra,noLoras);
 if(item?.source_settings)settings('Исходный кадр',item.source_settings);
 if(item&&!item.settings){
  const note=document.createElement('p');
  note.textContent='Параметры генерации не сохранились.';panel.append(note);
 }
}
function renderFrameLoras(item){
 const panel=$('frameLoras');
 panel.replaceChildren();
 if(item.first_prompt){
  const group=document.createElement('div'),heading=document.createElement('h3'),prompt=document.createElement('p');
  heading.textContent='Промпт первого прохода';prompt.textContent=item.first_prompt;
  group.append(heading,prompt);panel.append(group);
 }
 for(const [key,title] of [['first_loras','LoRA первого прохода'],['hires_loras','LoRA для Upscale']]){
  if(!Object.hasOwn(item,key)||item[key]?.length===0)continue;
  const entries=item[key],group=document.createElement('div'),heading=document.createElement('h3');
  heading.textContent=title;group.append(heading);
  if(entries?.length){
   const list=document.createElement('ul');
   for(const {id,weight} of entries){
    const row=document.createElement('li'),name=document.createElement('span'),value=document.createElement('b');
    name.textContent=id;value.textContent='× '+weight;
    row.append(name,value);list.append(row);
   }
   group.append(list);
  }else{
   const note=document.createElement('p');
   note.textContent='Нет данных о LoRA';
   group.append(note);
  }
  panel.append(group);
 }
 if(item.references?.length){
  const group=document.createElement('div'),heading=document.createElement('h3'),list=document.createElement('div');
  heading.textContent='Референсы ControlNet';list.className='frameRefs';
  for(const key of item.references){
   const image=new Image(),button=document.createElement('button');
   image.alt='Исходный референс';image.src=cnUrl(key);
   image.onerror=()=>{button.remove();if(!list.childElementCount)group.remove()};
   button.type='button';button.onclick=()=>cnView(image);button.append(image);list.append(button);
  }
  group.append(heading,list);panel.prepend(group);
 }
}
async function viewFrame(index){
 if(index<0||index>=pictures.length||$('reloadGallery').disabled)return;
 currentIndex=index;
 const picture=pictures[index],id=++detailVersion;
 lastViewed=frameKey(picture);
 $('frameMeta').replaceChildren();
 $('frameActions').replaceChildren(...pictureActions(picture,false));
 $('framePosition').textContent=(index+1)+' / '+pictures.length;
 $('frameBack').hidden=$('frameNext').hidden=pictures.length<2;
 frameMessage('');$('frameLoras').replaceChildren();$('framePrompt').textContent='';$('copyPrompt').disabled=true;
 promptTags.refresh('framePrompt');
 let item;
 frame.onload=()=>{if(id===detailVersion)renderFrameMeta(picture,item)};
 frame.alt='Кадр '+picture.number;frame.src=pictureUrl(picture);
 if(!$('detail').open)$('detail').showModal();
 zoomFrame(1);$('frameInfo').scrollTop=0;updateStrip();placeUndo();
 try{
  item=await call('picture',picture);
  if(id!==detailVersion)return;
  renderFrameMeta(picture,item);
  renderFrameLoras(item);
  $('framePrompt').textContent=item.prompt||'Файл промпта не найден.';
  promptTags.refresh('framePrompt');
  $('framePrompt').scrollTop=0;
  $('copyPrompt').disabled=!item.prompt;
 }catch(e){if(id===detailVersion)frameMessage(e.message)}
}
$('copyPrompt').onclick=async()=>{
 try{await navigator.clipboard.writeText($('framePrompt').textContent);frameMessage('Промпт скопирован.')}
 catch{frameMessage('Выделите текст промпта и нажмите Ctrl+C.')}
};
$('fullFrame').onerror=()=>{$('frameHint').textContent='Не удалось загрузить изображение. Обновите галерею.'};
$('galleryOpen').onclick=()=>openGallery(galleryMode,true);
$('gallery').onscroll=()=>{
 if($('gallery').open&&!$('reloadGallery').disabled)savedScroll=$('gallery').scrollTop;
};
$('gallery').onclose=()=>{clearUndo();++galleryVersion;$('reloadGallery').disabled=false;setSelectingUpscale(false)};
$('emptyTrash').onclick=emptyTrash;
$('galleryRecent').onclick=()=>taskMeta.kind==='video'?(switchMode(3),$('vidResults').scrollIntoView({block:'nearest'})):openGallery();
for(const button of $('galleryModes').children){
 button.onclick=()=>{parent.remember('galleryMode',button.dataset.mode);openGallery(button.dataset.mode)};
}
$('reloadGallery').onclick=()=>openGallery(galleryMode,true);
$('closeGallery').onclick=()=>$('gallery').close();
$('closeImage').onclick=$('closeDetail').onclick=()=>$('detail').close();
$('pageBack').onclick=()=>{page--;drawGallery()};
$('pageNext').onclick=()=>{page++;drawGallery()};
$('galleryGrid').onkeydown=event=>{
 if(!event.target.matches('.thumb')||event.ctrlKey||event.metaKey||event.altKey)return;
 const grid=$('galleryGrid');
 const columns=getComputedStyle(grid).gridTemplateColumns.split(' ').length;
 const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns,PageUp:-pageSize,PageDown:pageSize}[event.key];
 if(!delta)return;
 event.preventDefault();
 const index=Number(event.target.parentElement.dataset.index);
 const next=Math.max(0,Math.min(pictures.length-1,index+delta));
 lastViewed=frameKey(pictures[next]);revealFrame(next);
};
$('frameBack').onclick=()=>stepFrame(-1);
$('frameNext').onclick=()=>stepFrame(1);
$('detail').onkeydown=event=>{
 if(event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return;
 const key=event.key;
 if(key==='ArrowRight'||key==='ArrowLeft'){
  event.preventDefault();stepFrame(key==='ArrowRight'?1:-1);
 }else if(['+','=','-','0'].includes(key)){
  event.preventDefault();zoomFrame(key==='0'?1:zoom*(key==='-' ? .8 : 1.25));
 }else if(!event.repeat&&event.code==='KeyI'){
  event.preventDefault();$('togglePrompt').click();$('togglePrompt').focus();
 }else if(!event.repeat&&(event.code==='KeyF'||key==='Delete')){
  const action=key==='Delete'?'trash':'favorite';
  const button=$('frameActions').querySelector('[data-action="'+action+'"]');
  if(button){event.preventDefault();button.click()}
 }
};
$('detail').onclose=()=>{
 setFrameDetails(false);frame.onload=null;
 ++detailVersion;frame.removeAttribute('src');$('filmstrip').replaceChildren();
 drag=swipe=null;placeUndo();
 revealFrame(pictures.findIndex(p=>frameKey(p)===lastViewed));
 
};
let manualSending=false,recipeVersion=0,plainInitialized=false;
const sourceFrames={};
const modeButtons=[$('randomTab'),$('manualTab'),$('labTab'),$('videoTab')];
function switchMode(mode){
 const current=modeButtons[Number(mode)],lab=current===$('labTab'),manual=current!==$('randomTab');
 for(const b of modeButtons){
  b.setAttribute('aria-selected',String(b===current));
  b.toggleAttribute('focusgroupstart',b===current);
  b.tabIndex=b===current?0:-1;
 }
 $('manualPanel').hidden=current!==$('manualTab');
 $('labPanel').hidden=$('labLaunch').hidden=!lab;
 const isVideo=current===$('videoTab'),wasVideo=!$('videoPanel').hidden;
 $('plainLaunch').hidden=lab||isVideo;
 $('videoPanel').hidden=$('vidLaunch').hidden=!isVideo;
 document.body.classList.toggle('videoMode',isVideo);
 if(isVideo&&!wasVideo)videoUI.show();
 if(wasVideo&&!isVideo)videoUI.hide();
 $('randomPanel').hidden=$('randomSettings').hidden=manual;
 document.body.classList.toggle('manualMode',manual);
 $('railScroll').scrollTop=0;
 $('railDock').scrollTop=0;
 if(lab){
  if(!$('labRows').children.length)addVariant()
  if(!catalog)loadLoras();
  labSummary();
 }else if(!isVideo&&manual&&!plainInitialized)fillManual({});
 if(!manual)for(const id of editorIds)measure(id);
 studioMode(Number(mode));
}
for(const b of modeButtons){
 b.onclick=()=>switchMode(modeButtons.indexOf(b));
 b.onfocus=()=>{if(b.getAttribute('aria-selected')!=='true')switchMode(modeButtons.indexOf(b))};
}
$('modeTabs').onkeydown=event=>{
 if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
 event.preventDefault();
 const n=modeButtons.length;
 const next=event.key==='Home'?0:event.key==='End'?n-1:(modeButtons.indexOf(event.target)+(event.key==='ArrowRight'?1:-1)+n)%n;
 modeButtons[next].focus();
};
function frameUnit(n){
 const last=n%10;
 return n%100>=11&&n%100<=14?'кадров':last===1?'кадр':last>=2&&last<=4?'кадра':'кадров';
}
function refreshPlainCount(){
 const field=$('plainCount'),n=field.valueAsNumber,valid=field.validity.valid;
 for(const button of $('plainQuick').children)button.setAttribute('aria-pressed',String(n===Number(button.textContent)));
 const title=!valid?'Сгенерировать':n===1?'Сгенерировать кадр':'Сгенерировать '+n+' '+frameUnit(n);
 $('plainStart').textContent=title;
 $('plainCountHint').textContent=countHint(field,$('plainSeed').value);
}
for(const source of $('quickCounts').children){
 const button=document.createElement('button');
 button.type='button';button.textContent=source.textContent;
 button.onclick=()=>{$('plainCount').value=button.textContent;saveControlPref($('plainCount'));refreshPlainCount()};
 $('plainQuick').append(button);
}
$('plainCount').oninput=$('plainSeed').oninput=refreshPlainCount;
// The scene and manual editors share card controls, but never share their selections.
const sceneSetLimit=SCENE_SET_LIMIT_HERE;
const cnField=(name,lab=false)=>$((lab?'labCn':'cn')+name);
const cnCards=(row=null,lab=false)=>Array.from(row?row.querySelectorAll('.sceneCards .cnCard'):cnField('List',lab).children);
const cnSets=row=>Array.from(row.querySelector('.sceneCards').children);
function addControlSet(row,entries={},open=true){
 if(cnSets(row).length>=sceneSetLimit)return null;
 const group=$('controlSetTemplate').content.firstElementChild.cloneNode(true);
 group.open=open;
 const slots=group.querySelector('.setSlots'),file=group.querySelector('.setFile');
 row.querySelector('.sceneCards').append(group);
 for(const kind of ['openpose','depth'])cnAddCard({kind,...entries[kind]},row,slots);
 group.ready=true;
 const cards=Array.from(slots.children);
 group.querySelector('.setBoth').onclick=()=>file.click();
 const save=group.querySelector('.saveSet');
 save.onclick=()=>saveSetDialog(cards,save);
 file.onchange=async()=>{
  const image=file.files[0];file.value='';
  if(!image)return;
  if(cards.some(c=>c.photo())&&!await host.ask('Заменить карты набора?','Все карты будут созданы заново из одного референса.','Заменить'))return;
  for(const card of cards){
   card.uploadReference(image);
  }
 };
 group.querySelector('.setDelete').onclick=async()=>{
  if(cards.some(c=>c.photo())&&!await host.ask('Удалить набор из сцены?','Из сцены будут удалены все карты этого набора.','Удалить набор','trash'))return;
  if(group.contains(row.cnTarget))row.cnTarget=null;
  for(const card of cards)card.dispose();
  group.remove();syncSceneControls(row);markChanges();
 };
 if(open)row.cnTarget=cards[0];
 syncSceneControls(row);
 return group;
}
function syncSceneControls(row){
 const sets=cnSets(row);
 if(sets.some(set=>!set.ready))return;
 const drafts=[];
 let activeCount=0;
 sets.forEach((set,index)=>{
  const slots=Array.from(set.querySelector('.setSlots').children);
  const names=[];
  let filled=false,busy=false,failed=false;
  for(const card of slots){
   const other=slots.find(c=>c!==card);
   card.querySelector('.cnReuse').hidden=!other?.photo();
   if(!card.photo())continue;
   filled=true;
   busy||=card.processing();
   const draft={...card.draft(),group:index+1};
   drafts.push(draft);
   if(draft.enabled&&!draft.map&&!card.processing())failed=true;
   if(draft.enabled)names.push(draft.kind==='depth'?'Depth':'OpenPose');
  }
  if(names.length)activeCount++;
  set.querySelector(':scope > summary b').textContent='Набор '+(index+1);
  const status=set.querySelector('.setStatus');
  status.classList.toggle('problem',failed);
  status.textContent=busy?'Обработка…':failed?'Проверьте файл':names.join(' + ')||(filled?'Отключён':'Пустой');
 });
 row.controlDraft=drafts;
 row.querySelector('.setCount').textContent=sets.length?'· активно '+activeCount+' из '+sets.length:'';
 row.querySelector('.sceneMapOptions').hidden=!sets.length;
 row.querySelector('.addControlSet').disabled=sets.length>=sceneSetLimit;
 sceneSummary(row);
}
function sceneProcessing(){
 return sceneRows().some(row=>row.coverSaving||cnCards(row).some(card=>card.processing()));
}
const cnUrl=key=>'/control/TOKEN_HERE/'+key;
let cnModels=[],cnVersion=0;
const cnTargets=[null,null];
function cnSummary(lab=false){
 cnCards(null,lab).forEach((card,i)=>card.querySelector('.cnReuse').hidden=i===0);
 const on=cnCards(null,lab).filter(c=>c.querySelector('.cnOn').checked);
 cnField('Summary',lab).textContent=cnField('Enabled',lab).checked?on.map(c=>c.querySelector('.cnKind').value==='depth'?'Depth':'OpenPose').join(' + ')||'Нет карт':'Выкл.';
 cnField('Add',lab).disabled=cnCards(null,lab).length>=8;
}
function cnOptions(select,wanted){
 const value=wanted||select.value||cnModels.find(m=>/xinsir.*union.*sdxl/i.test(m))||cnModels[0]||'';
 select.replaceChildren(...cnModels.map(m=>new Option(m,m)));
 if(!cnModels.includes(value))select.add(new Option(value?'Недоступна · '+value:'Нет моделей',value));
 select.value=value;
}
async function refreshControls(){
 const version=++cnVersion;
 const refresh=document.querySelectorAll('#cnRefresh,#labCnRefresh,.sceneRefresh');
 for(const button of refresh)button.disabled=true;
 const status=text=>{for(const node of document.querySelectorAll('#cnStatus,#labCnStatus,.sceneModelStatus'))node.textContent=text};
 try{
  const result=await call('control/models');
  if(version!==cnVersion)return;
  cnModels=result.models;
  for(const card of document.querySelectorAll('.cnCard'))cnOptions(card.querySelector('.cnModel'));
  for(const row of [...sceneRows(),...$('sceneDraft').children])if(row.controlsMounted)syncSceneControls(row);
  status(cnModels.length?'':'В ComfyUI нет моделей ControlNet.');
 }catch(e){if(version===cnVersion)status(e.message)}
 finally{if(version===cnVersion)for(const button of refresh)button.disabled=false}
}
function cnView(image){
 $('cnFull').src=image.src;$('cnFullTitle').textContent=image.alt;
 $('cnViewer').showModal();
}
$('cnClose').onclick=()=>$('cnViewer').close();
$('cnViewer').onclick=e=>{if(e.target===$('cnViewer'))$('cnViewer').close()};
$('cnViewer').onclose=()=>$('cnFull').removeAttribute('src');
// Library entries point at stored files. Each destination receives independent controls.
const lib=$('setLibrary'),saveDialog=$('setSave');
const kindTitle=kind=>kind==='depth'?'Depth':'OpenPose';
const mapInfo=c=>kindTitle(c.kind)+' × '+c.strength+' · '+c.start+'–'+c.end+'% · '+
 (c.enabled===false?'Выкл.':[c.first?'Первый проход':'',c.hires?'Upscale':''].filter(Boolean).join(' + '));
let library=null;
function libraryProject(){return host.projectId?'«'+savedName+'»':'«Без проекта»'}
for(const dialog of [lib,saveDialog,$('setBuilder')]){
 for(const close of dialog.querySelectorAll('.libClose'))close.onclick=()=>dialog.close();
 dialog.oncancel=e=>{if(dialog.dataset.busy)e.preventDefault()};
}
function libBusy(dialog,on){
 dialog.dataset.busy=on?'1':'';
 for(const child of dialog.children)child.inert=on;
}
function saveSetDialog(cards,button,item=null){
 const rename=!!item;
 $('libSaveTitle').textContent=rename?'Переименовать набор':'Сохранить набор';
 $('libName').value=item?.name||'';
 saveDialog.hasDraft=()=>$('libName').value!==(item?.name||'');
 $('libSaveError').textContent='';
 $('libChoices').replaceChildren();
 const choices=[];
 let problem='';
 for(const kind of ['openpose','depth']){
  const options=[];
  cards.forEach((card,index)=>{
   const c=card.draft();
   if(c.kind!==kind||!card.photo())return;
   if(card.processing()){problem='Дождитесь обработки карт.';return}
   if(!c.map){problem='Есть необработанные карты. Проверьте файлы.';return}
   options.push({c,index});
  });
  if(!options.length)continue;
  const label=document.createElement('label'),body=document.createElement('span');
  const select=document.createElement('select'),img=new Image();
  img.alt=kindTitle(kind);
  body.textContent=img.alt;
  for(const {c,index} of options)select.add(new Option('Блок '+(index+1)+' · '+mapInfo(c),String(index)));
  select.add(new Option('Не сохранять',''));
  select.onchange=()=>{
   img.hidden=!select.value;
   if(select.value)img.src=cnUrl(cards[+select.value].draft().map);
   $('libCommit').disabled=choices.every(el=>!el.value);
  };
  choices.push(select);select.onchange();
  body.append(select);label.append(img,body);$('libChoices').append(label);
 }
 $('libCommit').disabled=!rename&&!choices.length;
 $('libSaveHint').textContent=rename?'Новое название будет видно в '+libraryProject()+'.':choices.length?
  'Набор сохранится в библиотеке '+libraryProject()+'.':
  problem||'Сначала загрузите референс или готовую карту в ControlNet.';
 $('libForm').onsubmit=async e=>{
  e.preventDefault();
  if(saveDialog.dataset.busy)return;
  const name=$('libName').value.trim();
  if(!name){$('libSaveError').textContent='Введите название.';return}
  libBusy(saveDialog,true);
  try{
   if(rename){
    const result=await call('library/rename',{id:item.id,name,revision:item.revision});
    item.revision=result.revision;
    item.name=name;renderLibrary();
   }else{
    const selected=choices.filter(el=>el.value).map(el=>cards[+el.value].draft());
    await call('library/save',{name,cards:selected});
    button.dataset.caption||=button.textContent;
    button.textContent='Сохранено ✓';
    clearTimeout(button.flash);
    button.flash=setTimeout(()=>{button.textContent=button.dataset.caption},2100);
   }
   saveDialog.close();
  }catch(err){$('libSaveError').textContent=err.message}
  finally{libBusy(saveDialog,false)}
 };
 saveDialog.showModal();$('libName').select();
}
function updateLibrarySelection(){
 const {selected,row,items,lab}=library;
 const count=selected.size;
 const existing=row?cnSets(row).filter(group=>Array.from(group.querySelector('.setSlots').children).some(c=>c.photo())).length:
   cnCards(null,lab).filter(c=>c.photo()).length;
 const size=items.filter(item=>selected.has(item.id)).reduce((n,item)=>n+item.cards.length,0);
 const importing=library.importing;
 const overflow=importing?count>sceneSetLimit:row?existing+count>sceneSetLimit:existing+size>8;
 $('libInsert').disabled=!count||overflow;
 $('libInsert').textContent=(importing?'Скопировать в проект':existing?'Добавить':'Вставить')+(count?' · '+count:'');
 $('libReplace').hidden=importing||!!row||!existing;
 $('libReplace').disabled=!count||size>8;
 $('libHint').textContent=importing?(overflow?'Выберите не больше '+sceneSetLimit+' наборов.':
  'Выберите наборы для '+libraryProject()+'. Оригиналы останутся в «Без проекта».'):overflow?(row?'В сцене может быть до '+sceneSetLimit+' наборов.':'В форме может быть до 8 карт.'):
  count?'Выбрано наборов · '+count+'     /     Карт · '+size:
  row?'Отметьте один или несколько наборов для случайного выбора.':'Выберите набор по названию. Нажмите на карту, чтобы увеличить её.';
 for(const node of $('libGrid').children){
  if(!node.dataset.id)continue;
  const active=selected.has(node.dataset.id);
  node.classList.toggle('chosen',active);
  node.querySelector('.libSelect').setAttribute('aria-pressed',String(active));
  node.querySelector('.libSelect span').textContent=active?'✓':'';
 }
}
function renderLibrary(){
 const {items,selected}=library,grid=$('libGrid');
 const query=$('libSearch').value.toLowerCase().trim(),kind=$('libKind').value;
 const nodes=[];
 for(const item of items){
  if(!item.name.toLowerCase().includes(query))continue;
  if(kind!=='all'&&(item.cards.length===2?'pair':item.cards[0].kind)!==kind)continue;
  const node=$('libItem').content.firstElementChild.cloneNode(true);
  node.dataset.id=item.id;
  const pick=node.querySelector('.libSelect');
  pick.querySelector('b').textContent=item.name;
  pick.onclick=()=>{
   $('libError').textContent='';
   if(selected.has(item.id))selected.delete(item.id);
   else selected.add(item.id);
   updateLibrarySelection();
  };
  const photos=[...new Set(item.cards.filter(c=>c.source&&c.source!==c.map).map(c=>c.source))];
  const previews=node.querySelector('.libPreviews');
  function preview(key,title,fallback){
   const zoom=document.createElement('button'),img=new Image(),label=document.createElement('span');
   zoom.type='button';img.loading='lazy';
   function show(id,text){
    img.alt=item.name+' · '+text;label.textContent=text;zoom.title='Увеличить · '+img.alt;img.src=cnUrl(id);
   }
   img.onerror=()=>{
    if(fallback){const card=fallback;fallback=null;show(card.map,kindTitle(card.kind))}
    else{label.textContent='Карта недоступна';zoom.disabled=true}
   };
   show(key,title);zoom.onclick=()=>cnView(img);zoom.append(img,label);previews.append(zoom);
  }
  for(const key of photos)preview(key,'Оригинал',item.cards.find(c=>c.source===key));
  for(const card of item.cards){
   if(!photos.length)preview(card.map,kindTitle(card.kind));
   const detail=document.createElement('button');
   detail.type='button';detail.className='mapLink';detail.textContent=mapInfo(card)+' ↗';
   detail.title='Открыть карту '+kindTitle(card.kind)+' · '+card.model;
   detail.onclick=()=>{const img=new Image();img.src=cnUrl(card.map);img.alt=item.name+' · '+kindTitle(card.kind);cnView(img)};
   node.querySelector('.libDetails').append(detail);
  }
  if(library.importing){
   node.querySelector('.libTools').remove();
   nodes.push(node);continue;
  }
  if(item.editable||photos.length){
   const edit=document.createElement('button');
   edit.type='button';edit.className='link poseCopy';edit.textContent=item.editable?'Править копию':'Создать позу';
   edit.title=item.editable?'Открыть позу и сохранить как новый набор':'Распознать позу по исходнику';
   edit.onclick=()=>openPoseMaker(item);
   node.querySelector('.libTools').prepend(edit);
  }
  node.querySelector('.libRename').onclick=()=>saveSetDialog([],null,item);
  node.querySelector('.libDelete').onclick=async()=>{
   if(!await host.ask('Удалить «'+item.name+'» из библиотеки?','Карты в проектах и генерациях сохранятся.','Удалить','trash'))return;
   libBusy(lib,true);
   try{
    await call('library/delete',{id:item.id,revision:item.revision});
    selected.delete(item.id);library.items=items.filter(it=>it.id!==item.id);
    renderLibrary();
   }catch(e){$('libError').textContent=e.message}
   finally{libBusy(lib,false)}
  };
  nodes.push(node);
 }
 if(!nodes.length){
  const blank=document.createElement('p');
  blank.textContent=items.length?'По вашему запросу ничего не найдено.':library.importing?'В «Без проекта» нет сохранённых наборов.':'Создайте OpenPose здесь или сохраните готовый набор из блока ControlNet.';
  nodes.push(blank);
 }
 grid.replaceChildren(...nodes);
 updateLibrarySelection();
}
async function openLibrary(row=null,lab=false,importing=false,selection=[]){
 const state={row,lab,importing,items:[],selected:new Set(selection)};
 library=state;
 $('libImport').hidden=!host.projectId;
 $('libImport').textContent=importing?'К наборам проекта':'Из «Без проекта»';
 $('buildSet').hidden=$('createPose').hidden=importing;
 $('libForceLabel').hidden=importing||!(lab&&$('labOnly').checked);
 $('libForceHires').checked=!$('libForceLabel').hidden;
 $('libSearch').value='';$('libKind').value=selection.length?'all':parent.readPref('libKind','all');
 $('libTarget').textContent=importing?'Копирование наборов из «Без проекта»':libraryProject()+'   /   '+(row?'Вставка в сцену':lab?'Вставка в тест LoRA':'Вставка в обычную генерацию');
 $('libGrid').replaceChildren();$('libError').textContent='';
 $('libHint').textContent='Загрузка…';$('libInsert').disabled=true;$('libReplace').hidden=true;
 $('buildSet').disabled=true;if(!lib.open)lib.showModal();$('libSearch').focus();
 try{
  const result=await call(importing?'library/unassigned':'library/list');
  if(state!==library||!lib.open)return;
  state.items=result.items;renderLibrary();$('libGrid').scrollTop=0;$('buildSet').disabled=false;
 }catch(e){if(state===library){$('libError').textContent=e.message;$('libHint').textContent=''}}
}
$('libImport').onclick=()=>openLibrary(library.row,library.lab,!library.importing);
$('libSearch').oninput=$('libKind').onchange=renderLibrary;
async function insertLibrary(replace){
 const {row,lab,selected}=library;
 if(lib.dataset.busy||!selected.size)return;
 if(replace&&!await host.ask('Заменить карты ControlNet?','Вместо текущих карт будут загружены выбранные наборы.','Заменить'))return;
 libBusy(lib,true);
 try{
  if(library.importing){
   const {ids}=await call('library/import',{ids:Array.from(selected)});
   await openLibrary(row,lab,false,ids);
   return;
  }
  const {sets}=await call('library/load',{ids:Array.from(selected)});
  applyControlSets(sets,row,lib,lab,replace);
 }catch(e){$('libError').textContent=e.message}
 finally{libBusy(lib,false)}
}
function applyControlSets(sets,row,dialog,lab=false,replace=false){
  let focus;
  if(row){
   if(!row.isConnected||!row.querySelector('.sceneDialog').open)throw Error('Откройте сцену заново.');
   const vacant=cnSets(row).filter(group=>Array.from(group.querySelector('.setSlots').children).every(c=>!c.photo()));
   if(cnSets(row).length-vacant.length+sets.length>sceneSetLimit)throw Error('Слишком много наборов для этой сцены.');
   for(const cards of sets){
    const empty=vacant.shift();
    if(empty)empty.querySelector('.setDelete').click();
    const pair=Object.fromEntries(cards.map(c=>[c.kind,c]));
    const group=addControlSet(row,pair,sets.length===1);
    focus||=group;
   }
   syncSceneControls(row);markChanges();
  }else{
   const existing=cnCards(null,lab),keep=existing.filter(c=>!replace&&c.photo());
   const cards=sets.flat();
   if(keep.length+cards.length>8)throw Error('В форме может быть до 8 карт ControlNet.');
   for(const card of existing)if(!keep.includes(card)){card.dispose();card.remove()}
   cnField('Enabled',lab).checked=true;
   for(const entry of cards){
    if(lab&&$('labOnly').checked&&$('libForceHires').checked)entry.hires=true;
    const card=cnAddCard(entry,null,null,lab);
    focus||=card;
   }
   if(!keep.length&&cnField('Auto',lab).checked){
    const image=focus.querySelector('.cnSource img');
    const fit=()=>{if(focus.isConnected&&cnField('Auto',lab).checked&&cnCards(null,lab)[0]===focus)cnFit(image,lab)};
    if(image.naturalWidth)fit();else image.addEventListener('load',fit,{once:true});
   }
   cnSummary(lab);
   unfold(focus);
  }
  dialog.close();
  refreshControls();
  focus.scrollIntoView({block:'nearest'});
  focus.querySelector('summary').focus({preventScroll:true});
}
$('libInsert').onclick=()=>insertLibrary(false);
$('libReplace').onclick=()=>insertLibrary(true);

// Independent drafts. Opening or cancelling this dialog never edits the destination.
const builder=$('setBuilder'),builderSlots=$('builderSlots');
let builderFocus=null,editingSet=null;
const builderCards=()=>Array.from(builderSlots.querySelectorAll('.cnCard'));
function builderStatus(){
 const cards=builderCards(),busy=cards.some(c=>c.processing());
 const ready=cards.filter(c=>c.draft().map);
 $('insertSet').disabled=$('builderCopy').disabled=$('builderSave').disabled=busy||!ready.length||cards.some(c=>c.photo()&&!c.draft().map);
 $('builderStatus').textContent=busy?'Обрабатываю карты…':ready.length?
  'В наборе · '+ready.map(c=>kindTitle(c.draft().kind)).join(' + '):'Загрузите фото или выберите карту из набора.';
}
function builderSlot(slot,kind,config={},from=''){
 const old=slot.querySelector('.cnCard');
 if(old){old.dispose();old.remove()}
 const card=cnAddCard({...config,kind},null,slot);
 if(!builderFocus||builderFocus===old)builderFocus=card;
 const label=document.createElement('label'),select=document.createElement('select');
 label.append('Карта из библиотеки',select);
 select.add(new Option('Выбрать набор…',''));
 for(const item of library.items){
  if(item.cards.some(c=>c.kind===kind))select.add(new Option(item.name,item.id));
 }
 select.disabled=select.options.length===1;
 if(from)select.value=from;
 select.options[0].disabled=true;
 card.querySelector('.cnClear').addEventListener('click',()=>select.selectedIndex=0);
 card.addEventListener('builderupload',()=>select.selectedIndex=0);
 select.onchange=()=>{
  const entry=library.items.find(i=>i.id===select.value)?.cards.find(c=>c.kind===kind);
  if(entry)builderSlot(slot,kind,entry,select.value);
 };
 card.querySelector('.cnProcessor').closest('label').after(label);
 builderStatus();
}
let originalSetDraft='';
function setDraft(){
 return JSON.stringify([$('builderName').value,builderCards().filter(c=>c.photo()).map(c=>c.draft())]);
}
builder.hasDraft=()=>builderCards().some(c=>c.processing())||setDraft()!==originalSetDraft;
function leaveSetEditor(){
 return !builder.hasDraft()||
  host.ask('Закрыть редактор?','Несохранённые изменения набора будут потеряны.','Закрыть без сохранения');
}
function showSetBuilder(item=null){
 editingSet=item;
 $('builderTitle').textContent=item?'Редактировать набор ControlNet':'Создать набор ControlNet';
 $('builderSave').textContent=item?'Сохранить изменения':'Сохранить набор';
 $('builderCopy').hidden=$('setActions').hidden=!item;
 $('builderHint').hidden=!!item;
 $('builderName').value=item?.name||'';$('builderError').textContent='';
 builderFocus=null;
 for(const kind of ['openpose','depth']){
  const slot=document.createElement('div');builderSlots.append(slot);
  const card=item?.cards.find(c=>c.kind===kind);
  builderSlot(slot,kind,card,card?item.id:'');
 }
 originalSetDraft=setDraft();
 builder.showModal();builder.querySelector('.builderScroll').scrollTop=0;
 $('builderName').focus();
 if(!cnModels.length)refreshControls();
}
$('buildSet').onclick=()=>showSetBuilder();
builder.onclose=()=>{
 for(const card of builderCards())card.dispose();
 builderSlots.replaceChildren();builderFocus=null;editingSet=null;
};
$('builderBoth').onclick=()=>$('builderPhoto').click();
$('builderPhoto').onchange=e=>{
 const image=e.target.files[0];e.target.value='';
 if(!image)return;
 for(const card of builderCards()){
  card.uploadReference(image);
 }
};
builder.addEventListener('paste',e=>{
 const image=Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/'));
 if(!image||!builderFocus)return;
 e.preventDefault();e.stopPropagation();builderFocus.upload(image);
});
function builderData(){
 const cards=builderCards().filter(c=>c.photo());
 if(!cards.length||cards.some(c=>c.processing()||!c.draft().map)){
  throw Error('Дождитесь обработки или уберите незавершённую карту.');
 }
 if(cards.some(c=>!c.querySelector('.cnFirst').checked&&!c.querySelector('.cnHires').checked)){
  throw Error('Выберите проход для каждой карты.');
 }
 if(cards.some(c=>c.querySelector('input[type=number]:invalid')||c.draft().start>=c.draft().end)){
  throw Error('Проверьте силу и интервал карт. Начало должно быть раньше конца.');
 }
 return cards.map(c=>c.draft());
}
async function saveControlSet(copy=false){
 if(builder.dataset.busy)return;
 const error=$('builderError');
 let name=$('builderName').value.trim();
 if(copy&&editingSet&&name===editingSet.name){
  name=await host.ask('Название копии','','Создать копию','save',name.slice(0,90)+' · копия');
  if(!name)return;
 }
 error.textContent='';
 if(!name){error.textContent='Укажите название набора.';$('builderName').focus();return}
 libBusy(builder,true);
 try{
  const data=builderData();
  const current=copy?null:editingSet;
  const {id,revision,editable}=await call(current?'library/update':'library/save',{
   name,cards:data,id:current?.id,revision:current?.revision
  });
  if(!lib.open){
   builder.close();cardDeck.reloadShelf(true);
   host.notify((current?'Изменения сохранены · ':'Набор сохранён · ')+name);return;
  }
  library.items.unshift({id,name,cards:data,revision,editable});
  library.selected.clear();library.selected.add(id);
  $('libSearch').value='';$('libKind').value='all';$('libError').textContent='';
  builder.close();renderLibrary();$('libGrid').scrollTop=0;
 }catch(e){error.textContent=e.message}
 finally{libBusy(builder,false)}
}
$('builderSave').onclick=()=>saveControlSet();
$('builderCopy').onclick=()=>saveControlSet(true);
function poseDetector(config){
 if(config?.source||config?.map||config?.detector)return config.detector==='sdpose'?'sdpose':'auto';
 return parent.readPref('poseDetector','auto')==='sdpose'?'sdpose':'auto';
}

// Library pose editor. Only the server renderer writes the final OpenPose map.
const openPoseMaker=(()=>{
 const detector=$('poseDetector');
 detector.onchange=()=>parent.remember('poseDetector',detector.value);
 let detectedWith;
 const dialog=$('poseMaker'),canvas=$('poseCanvas'),ctx=canvas.getContext('2d'),stage=$('poseStage');
 const joint=$('poseJoint'),person=$('posePerson'),name=$('poseName'),format=$('poseFormat');
 const labels=['Нос','Шея','Правое плечо','Правый локоть','Правое запястье','Левое плечо','Левый локоть','Левое запястье',
 'Правое бедро','Правое колено','Правая лодыжка','Левое бедро','Левое колено','Левая лодыжка','Правый глаз','Левый глаз','Правое ухо','Левое ухо'];
 const limbs=[[1,2],[1,5],[2,3],[3,4],[5,6],[6,7],[1,8],[8,9],[9,10],[1,11],[11,12],[12,13],[1,0],[0,14],[14,16],[0,15],[15,17]];
 const template=[[0,-.39],[0,-.28],[-.12,-.27],[-.16,-.10],[-.19,.06],[.12,-.27],[.16,-.10],[.19,.06],
 [-.075,.055],[-.09,.24],[-.105,.43],[.075,.055],[.09,.24],[.105,.43],[-.025,-.405],[.025,-.405],[-.052,-.39],[.052,-.39]];
 let pose,index,part,source,photo,drag,undo,clean,busy,editingPose=null;
 let marking=false,inline=null,placeSelected=false;
 const validFigure=p=>p.slice(0,18).filter(Boolean).length>=2;
 const emptyFigure=()=>Array(134).fill(null);
 // Visibility belongs to this editor session only. The saved pose includes every figure.
 let hidden=[];
 function syncFigures(){
  if(!pose.people[index]||hidden[index])index=pose.people.findIndex((_,i)=>!hidden[i]);
  if(person.children.length!==pose.people.length){
   person.replaceChildren();
   pose.people.forEach((_,i)=>{
    const row=$('poseFigureTemplate').content.firstElementChild.cloneNode(true);
    const select=row.querySelector('.poseSelect'),eye=row.querySelector('.poseEye');
    select.textContent='Фигура '+(i+1);
    select.onclick=()=>{
     if(drag)return;
     if(i!==index)marking=false;
     hidden[i]=false;index=i;clean=false;sync();
    };
    eye.onclick=()=>{
     if(drag)return;
     if(i===index)marking=false;
     hidden[i]=!hidden[i];sync();
    };
    person.append(row);
   });
  }
  Array.from(person.children).forEach((row,i)=>{
   row.classList.toggle('active',i===index);
   row.classList.toggle('muted',hidden[i]);
   row.querySelector('.poseSelect').setAttribute('aria-pressed',String(i===index));
   const eye=row.querySelector('.poseEye');
   eye.title=(hidden[i]?'Показать':'Скрыть')+' фигуру '+(i+1);
   eye.setAttribute('aria-label',eye.title);
  });
  const count=hidden.filter(Boolean).length;
  $('poseVisibility').hidden=pose.people.length<2;
  $('poseShowAll').disabled=!count;
  $('poseSolo').disabled=pose.people.length-count<2;
  $('poseHiddenNote').hidden=!count;
  $('poseMove').disabled=index<0||marking;
  canvas.style.cursor=index<0?'default':'crosshair';
 }
 $('poseSolo').onclick=()=>{
  if(drag||index<0)return;
  hidden=pose.people.map((_,i)=>i!==index);sync();
 };
 $('poseShowAll').onclick=()=>{if(!drag){hidden.fill(false);sync()}};
 const message=(text,problem=false)=>{$('poseMessage').textContent=text;$('poseMessage').classList.toggle('problem',problem)};
 const clamp=(n,max)=>Math.max(1,Math.min(max-1,n));
 const loc=(x,y)=>[clamp(x,pose.w),clamp(y,pose.h)];
 function figure(){
  const {w,h,people}=pose,scale=Math.min(w*1.35,h),x=w*[.5,.75,.25,.62,.38][people.length%5];
  return template.map(([dx,dy])=>loc(x+dx*scale,h*.5+dy*scale)).concat(Array(116).fill(null));
 }
 function fit(){
  if(!dialog.open||!pose)return;
  const scale=Math.min(stage.clientWidth/pose.w,stage.clientHeight/pose.h);
  canvas.style.width=pose.w*scale+'px';canvas.style.height=pose.h*scale+'px';
  draw();
 }
 new ResizeObserver(fit).observe(stage);
 function draw(){
  const {w,h,people}=pose;
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  ctx.fillStyle='black';ctx.fillRect(0,0,w,h);
  if(photo&&!clean){ctx.globalAlpha=+$('poseBlend').value/100;ctx.drawImage(photo,0,0,w,h);ctx.globalAlpha=1}
  const unit=w/Math.max(1,canvas.getBoundingClientRect().width),thick=Math.max(1,Math.round(Math.max(w,h)/400));
  function line(a,b,color,width){
   if(!a||!b)return;
   ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.lineWidth=width;ctx.strokeStyle=color;ctx.stroke();
  }
  function dot(point,color,r,ring=false){
   if(!point)return;
   ctx.beginPath();ctx.arc(...point,r,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
   if(ring){ctx.lineWidth=unit*2;ctx.strokeStyle='#fff';ctx.stroke()}
  }
  people.forEach((p,i)=>{
   if(hidden[i])return;
   ctx.globalAlpha=clean||i===index?1:.6;
   limbs.forEach(([a,b],n)=>line(p[a],p[b],'hsl('+n*20+' 90% 39%)',clean?thick*2:Math.max(thick*2,unit*4)));
   if(pose.face)for(let k=24;k<92;k++)dot(p[k],'#fff',2);
   if(pose.hands)for(const start of [92,113]){
    for(let k=1;k<=20;k++)line(p[start+(k%4===1?0:k-1)],p[start+k],'hsl('+(k-1)*18+' 100% 50%)',2);
    for(let k=0;k<=20;k++)dot(p[start+k],'#ff4545',2);
   }
   for(let k=0;k<18;k++)dot(p[k],'hsl('+k*20+' 100% 54%)',clean?4:unit*(i===index?6:4),!clean&&i===index&&part===k);
  });
  ctx.globalAlpha=1;
 }
 function sync(){
  syncFigures();
  const p=pose.people[index];
  if(!p)marking=false;
  $('poseGuide').hidden=!marking||clean;
  $('poseHelp').hidden=marking;
  $('poseManual').hidden=marking;
  $('poseManual').disabled=!p&&pose.people.length>=12;
  $('poseDone').disabled=!p||!validFigure(p);
  if(marking){
   const step=document.createElement('span');
   step.textContent=(part+1)+' / '+labels.length;
   $('poseStep').replaceChildren(step,labels[part]);
   $('poseSkip').textContent=p[part]?'Далее':'Пропустить';
   canvas.setAttribute('aria-label','Укажите точку «'+labels[part]+'»');
  }else canvas.setAttribute('aria-label','Холст OpenPose');
  joint.replaceChildren(...labels.map((text,k)=>new Option(text+(p&&!p[k]?' · нет':''),k)));
  joint.value=String(part);joint.disabled=!p;
  $('poseHide').disabled=!p?.[part];$('poseRemove').disabled=!p;
  $('poseAdd').disabled=pose.people.length>=12||marking&&!validFigure(p);
  $('poseSave').disabled=!pose.people.length||!pose.people.every(validFigure);
  $('poseUndo').disabled=!undo.length;$('poseClean').setAttribute('aria-pressed',String(clean));
  $('poseScale').hidden=!p||marking;
  $('poseSize').textContent=pose.w+' × '+pose.h;
  for(const id of ['poseBlendLabel','poseBlank','poseDetectAgain'])$(id).hidden=!source;
  $('poseExtras').hidden=!pose.people.some(points=>points.slice(24).some(Boolean));
  $('poseDepthLabel').hidden=!source||!!editingPose||!!inline;
  $('poseFormatLabel').hidden=!!source;
  $('poseHands').checked=pose.hands;$('poseFace').checked=pose.face;
  format.value=pose.w+'x'+pose.h;
  $('poseClean').textContent=clean?'К правке':'Только карта';
  fit();
 }
 function scaleFigure(scale){
  const p=pose.people[index],valid=p.filter(Boolean);
  if(!valid.length)return;
  const center=[0,1].map(k=>{
   const coords=valid.map(q=>q[k]);return (Math.min(...coords)+Math.max(...coords))/2;
  });
  const result=p.map(q=>q&&q.map((v,k)=>center[k]+(v-center[k])*scale));
  if(result.some(q=>q&&(q[0]<1||q[0]>=pose.w||q[1]<1||q[1]>=pose.h))){
   message('Фигура выходит за края. Переместите её ближе к центру.',true);return;
  }
  record();pose.people[index]=result;message('');sync();
 }
 $('poseDown').onclick=()=>scaleFigure(.9);
 $('poseUp').onclick=()=>scaleFigure(1.1);
 function record(){
  undo.push(structuredClone({pose,index,part,hidden,marking}));
  if(undo.length>50)undo.shift();
  clean=false;
 }
 function reset(data,key='',image=null,withTemplate=!key){
  hidden=data.people.map(()=>false);
  pose=data;photo=image;source=key;index=0;part=1;undo=[];drag=null;clean=false;marking=false;
  $('poseMove').checked=parent.readPref('poseMove',false);$('poseDepth').checked=parent.readPref('poseDepth',false);
  $('poseBlend').value=parent.readPref('poseBlend',50);message('');
  if(withTemplate&&!pose.people.length){pose.people.push(figure());hidden.push(false)}
  if(!pose.people.length)message('Поза не распознана. Нажмите «Расставить точки с нуля».');
  sync();
 }
 const blank=()=>{
  const size=parent.readPref('poseFormat','832x1216');
  const [w,h]=([...format.options].some(o=>o.value===size)?size:'832x1216').split('x').map(Number);
  reset({w,h,people:[],face:parent.readPref('poseFace',true),hands:parent.readPref('poseHands',true)});
 };
 $('poseUndo').onclick=()=>{
  if(!undo.length||drag)return;
  placeSelected=false;
  const previous=undo.pop();
  if(previous.pose.people.length!==pose.people.length)hidden=previous.hidden;
  ({pose,index,part,marking}=previous);clean=false;message('');sync();
 };
 $('poseClean').onclick=()=>{clean=!clean;sync()};
 $('poseBlend').oninput=()=>{clean=false;sync()};
 $('poseBlank').onclick=blank;
 function beginManual(){
  if(drag||!pose||index<0&&pose.people.length>=12)return;
  record();
  if(index<0){
   index=pose.people.length;
   hidden.push(false);
  }
  pose.people[index]=emptyFigure();
  part=0;marking=true;
  if(source&&Number($('poseBlend').value)===0)$('poseBlend').value=50;
  message('Клик ставит точку, Tab выбирает следующую. Стороны указаны для самой фигуры.');
  sync();
 }
 function finishManual(){
  marking=false;
  message('Тяните точки для правки. Чтобы добавить ещё одну фигуру, нажмите «＋ Фигура».');
  sync();
 }
 function advance(){
  if(marking&&!pose.people[index][part])record();
  part=(part+1)%labels.length;
  if(marking&&part===0){
   if(validFigure(pose.people[index])){finishManual();return}
   message('Укажите хотя бы две точки тела.',true);
  }
  sync();
 }
 $('poseManual').onclick=beginManual;
 $('poseSkip').onclick=()=>{if(!drag)advance()};
 $('poseDone').onclick=()=>{if(!drag)finishManual()};
 $('poseAdd').onclick=()=>{
  record();index=pose.people.length;pose.people.push(marking?emptyFigure():figure());hidden.push(false);part=marking?0:1;message('');sync();
 };
 $('poseRemove').onclick=()=>{record();marking=false;pose.people.splice(index,1);hidden.splice(index,1);index=Math.max(0,index-1);message('');sync()};
 $('poseHide').onclick=()=>{
  record();const p=pose.people[index];p[part]=null;
  if(part===4)p.fill(null,113,134);
  if(part===7)p.fill(null,92,113);
  if(part===0)p.fill(null,24,92);
  sync();
 };
 joint.onchange=()=>{part=+joint.value;clean=false;sync()};
 $('poseHands').onchange=()=>{record();pose.hands=$('poseHands').checked;sync()};
 $('poseFace').onchange=()=>{record();pose.face=$('poseFace').checked;sync()};
 format.onchange=()=>{
  const [w,h]=format.value.split('x').map(Number);
  record();
  const scale=Math.min(w/pose.w,h/pose.h);
  pose.people=pose.people.map(p=>p.map(q=>q&&[clamp((q[0]-pose.w/2)*scale+w/2,w),clamp((q[1]-pose.h/2)*scale+h/2,h)]));
  pose.w=w;pose.h=h;sync();
 };
 function xy(e){
  const r=canvas.getBoundingClientRect();
  return loc((e.clientX-r.left)*pose.w/r.width,(e.clientY-r.top)*pose.h/r.height);
 }
 function move(e){
  if(!drag||drag.id!==e.pointerId)return;
  const to=xy(e),p=pose.people[index],{from,points,all}=drag;
  let dx=to[0]-from[0],dy=to[1]-from[1];
  if(all){
   const xs=points.filter(Boolean).map(q=>q[0]),ys=points.filter(Boolean).map(q=>q[1]);
   dx=Math.max(-Math.min(...xs),Math.min(pose.w-1-Math.max(...xs),dx));
   dy=Math.max(-Math.min(...ys),Math.min(pose.h-1-Math.max(...ys),dy));
  }else p[part]=to;
  // Face and hand keypoints follow the nose or the corresponding wrist.
  const range=all?[0,134]:part===0?[24,92]:part===7?[92,113]:part===4?[113,134]:[0,0];
  for(let k=range[0];k<range[1];k++){
   const q=points[k];if(q)p[k]=loc(q[0]+dx,q[1]+dy);
  }
  draw();
 }
 canvas.onpointerdown=e=>{
  if(e.button!==0||drag||index<0)return;
  if(clean){clean=false;sync();return}
  e.preventDefault();
  canvas.focus({preventScroll:true});
  const all=e.shiftKey||$('poseMove').checked;
  const placing=marking||(placeSelected&&!all);
  placeSelected=false;
  if(placing){
   // Allow closely spaced joints and overlapping bodies without selecting a neighbour.
   record();
   const points=structuredClone(pose.people[index]);
   drag={id:e.pointerId,placing:true,points,from:points[part]||xy(e)};
   canvas.setPointerCapture(e.pointerId);
   move(e);
   return;
  }
  const at=xy(e);
  let best=16*pose.w/canvas.getBoundingClientRect().width,hit=null;
  pose.people.forEach((p,i)=>p.slice(0,18).forEach((q,k)=>{
   if(!q||hidden[i])return;
   const d=Math.hypot(q[0]-at[0],q[1]-at[1]);
   if(d<best||(d===best&&i===index)){best=d;hit=[i,k]}
  }));
  record();
  if(hit)[index,part]=hit;
  const points=structuredClone(pose.people[index]);
  drag={id:e.pointerId,all,points,from:all?at:points[part]||at};
  canvas.setPointerCapture(e.pointerId);
  if(!all&&!hit)move(e);
  message("");
  sync();
 };
 canvas.onpointermove=move;
 canvas.onpointerup=e=>{
  if(!drag?.placing||drag.id!==e.pointerId)return;
  move(e);drag=null;sync();
 };
 canvas.onpointercancel=e=>{
  if(drag?.placing&&drag.id===e.pointerId){pose.people[index]=drag.points;undo.pop();drag=null;sync()}
 };
 canvas.onlostpointercapture=()=>{drag=null;sync()};
 canvas.onblur=()=>{placeSelected=false};
 canvas.onkeydown=e=>{
  if(e.key!=='Tab'||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.isComposing
     ||clean||index<0||(!marking&&$('poseMove').checked))return;
  e.preventDefault();e.stopPropagation();
  if(busy||drag||e.repeat)return;
  placeSelected=!marking;
  advance();
 };
 dialog.onkeydown=e=>{
  if(e.key==='Delete'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey&&!e.isComposing
     &&!e.target.matches('input:not([type=checkbox],[type=range]),textarea')&&!e.target.isContentEditable){
   e.preventDefault();e.stopPropagation();
   if(!e.repeat&&!busy&&!drag)$('poseHide').click();
  }
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyZ'&&e.target!==name){e.preventDefault();$('poseUndo').click()}
 };

 async function task(text,fn){
  if(busy)return;
  message(text);busy=true;libBusy(dialog,true);
  try{await fn()}catch(error){message(error.message,true)}
  finally{busy=false;libBusy(dialog,false)}
 }
 async function load(data,key){
  let image=null;
  if(key){image=new Image();image.src=cnUrl(key);await image.decode()}
  reset(data,key,image);
 }
 async function processPose(method,body){
  const response=await fetch('/control/process/'+method,{method:'POST',headers:{'X-Session':'TOKEN_HERE'},body});
  const result=await response.json();
  if(!response.ok)throw Error(result.message);
  return result;
 }
 async function manualReference(ref,withTemplate=false){
  const key=typeof ref==='string'?ref:(await processPose('ready',ref)).source;
  const image=new Image();image.src=cnUrl(key);await image.decode();
  reset({w:image.naturalWidth,h:image.naturalHeight,people:[],face:false,hands:false},key,image,withTemplate);
  if(!withTemplate)beginManual();
 }
 async function detect(file,replace=false){
  const method=detector.value==='sdpose'?'sdpose-points':'pose-points';
  let result;
  try{
   result=await processPose(method,file);
  }catch(error){
   if(replace)throw error;
   await manualReference(file);
   message('Не удалось распознать позу. Расставьте точки вручную.');
   return;
  }
  if(replace&&!result.pose.people.length)throw Error('Фигуры не найдены. Прежняя разметка сохранена.');
  await load(result.pose,result.source);
  detectedWith=detector.value;
  if(!pose.people.length){
   beginManual();
   message('Фигуры не найдены. Расставьте точки вручную.');
  }
 }
 const detecting=fn=>task('Распознаю позу с помощью '+detector.selectedOptions[0].textContent+'…',fn);
 const upload=file=>{
  if(!file||file.size>32*1024*1024){message('Выберите изображение до 32 МБ.',true);return}
  const run=marking?fn=>task('Открываю референс…',fn):detecting;
  run(async()=>{
   if(marking)await manualReference(file);else await detect(file);
   if(!name.value.trim()&&file.name)name.value=file.name.replace(/\.[^.]+$/,'').slice(0,100);
  });
 };
 $('poseDetectAgain').onclick=async()=>{
  if(!source||busy||!await host.ask('Распознать позу заново?','Текущие точки будут заменены результатом нового распознавания.','Распознать'))return;
  detecting(async()=>{
   const response=await fetch(cnUrl(source));
   if(!response.ok)throw Error('Не удалось загрузить референс.');
   await detect(await response.blob(),true);
  });
 };
 $('poseUpload').onclick=()=>$('poseFile').click();
 $('poseFile').onchange=e=>{const file=e.target.files[0];e.target.value='';if(file)upload(file)};
 dialog.ondragover=e=>e.preventDefault();
 dialog.ondrop=e=>{e.preventDefault();e.stopPropagation();const file=e.dataTransfer.files[0];if(file)upload(file)};
 document.addEventListener('paste',e=>{
  if(!dialog.open)return;
  const file=Array.from(e.clipboardData?.files||[]).find(f=>f.type.startsWith('image/'));
  if(file){e.stopImmediatePropagation();e.preventDefault();upload(file)}
 },true);
 dialog.oncancel=e=>{if(busy)e.preventDefault()};
 $('poseClose').onclick=()=>dialog.close();
 dialog.onclose=()=>{photo=null;undo=[];drag=null;inline=null;ctx.clearRect(0,0,canvas.width,canvas.height)};
 $('poseSave').onclick=()=>{
  if(inline){
   task('Создаю карту OpenPose…',async()=>{
    const {map}=await processPose('pose-render',JSON.stringify(pose));
    inline.apply({map,source:source||map},detectedWith);
    dialog.close();
   });
   return;
  }
  const text=name.value.trim(),depth=!editingPose&&!!source&&$('poseDepth').checked;
  if(!text){message('Введите название набора.',true);name.focus();return}
  if(library.items.some(it=>it.id!==editingPose?.id&&it.name.toLowerCase()===text.toLowerCase())){message('Такое название уже есть. Выберите другое.',true);name.focus();return}
  task(depth?'Создаю OpenPose и Depth…':'Сохраняю OpenPose…',async()=>{
   const select=document.createElement('select');cnOptions(select);
   const result=await call('library/create-pose',{name:text,pose,source,depth,model:select.value,detector:detectedWith,
    id:editingPose?.id,revision:editingPose?.revision});
   dialog.close();
   $('libSearch').value='';$('libKind').value='all';$('libError').textContent='';
   if(!lib.open){cardDeck.reloadShelf(true);host.notify('Поза сохранена · '+text);return}
   library.selected.clear();library.selected.add(result.id);
   try{
    library.items=(await call('library/list')).items;
    renderLibrary();$('libGrid').scrollTop=0;
   }catch(e){$('libError').textContent='Набор сохранён. Откройте библиотеку заново.'}
  });
 };
 return function(item,update=false,destination=null){
  inline=destination;
  editingPose=update?item:null;
  detectedWith=detector.value=inline?.detector||poseDetector(item?.cards.find(c=>c.kind==='openpose'));
  $('poseNameLabel').hidden=!!inline;
  dialog.showModal();blank();name.value=editingPose?item.name:item?(item.name.slice(0,90)+' · копия'):'';
  $('poseTitle').textContent=inline?'Разметка OpenPose':editingPose?'Редактировать OpenPose':item?.editable?'Править копию OpenPose':'Создать OpenPose';
  $('poseSave').textContent=inline?'Применить карту':editingPose?'Сохранить изменения':'Сохранить в библиотеку';
  dialog.querySelector('.posePanel').scrollTop=0;
  const draft=()=>JSON.stringify([name.value,pose,source,$('poseDepth').checked]);
  let initial=draft();
  dialog.hasDraft=()=>draft()!==initial;
  if(inline){
   if(!inline.map&&!inline.ref)return;
   $('poseSave').disabled=true;
   task('Открываю референс…',async()=>{
    const saved=inline.map&&(await call('control/pose',{map:inline.map})).pose;
    if(saved?.people.length)await load(saved,inline.ref===inline.map?'':inline.ref);
    else if(inline.ref)await manualReference(inline.ref,true);
    else blank();
    initial=draft();
   });
   return;
  }
  if(!item){name.focus();return}
  if(editingPose)$('poseSave').disabled=true;
  task('Загружаю позу…',async()=>{
   const key=item.cards.find(c=>c.kind==='openpose'&&c.source!==c.map)?.source||
    (!editingPose&&item.cards.find(c=>c.source!==c.map)?.source)||'';
   if(item.editable)await load((await call('library/pose',{id:item.id})).pose,key);
   else await detect(await (await fetch(cnUrl(key))).blob());
   $('poseDepth').checked=!!key&&item.cards.some(c=>c.kind==='depth'&&c.source===key);
   initial=draft();
  });
 };
})();
$('createPose').onclick=()=>openPoseMaker();
function standalonePose(build,items,item=null){
 library={items,selected:new Set(),row:null,lab:false,importing:false};
 if(build)showSetBuilder(item);else openPoseMaker();
}

function cnFit(image,lab=false){
 if(lab&&$('labOnly').checked)return;
 const ratio=image.naturalWidth/image.naturalHeight;
 if(!ratio||!Number.isFinite(ratio))return;
 const h=Math.min(Math.sqrt(1024*1024/ratio),1536,1536/ratio);
 const side=n=>Math.max(256,Math.round(n/16)*16);
 $(lab?'labW':'plainW').value=side(h*ratio);$(lab?'labH':'plainH').value=side(h);
 if(lab)updateLabMode();else renderSize(true);
 for(const field of lab?['labW','labH']:['plainW','plainH'])saveControlPref($(field));
}
function cnAddCard(config={},row=null,slots=null,lab=false){
 const building=!!slots&&!row;
 const cards=()=>building?builderCards():cnCards(row,lab);
 const summary=()=>building?builderStatus():row?syncSceneControls(row):cnSummary(lab);
 const target=card=>{if(building)builderFocus=card;else if(row)row.cnTarget=card;else cnTargets[+lab]=card};
 const card=$('cnTemplate').content.firstElementChild.cloneNode(true);
 const q=selector=>card.querySelector(selector);
 const kind=q('.cnKind'),processor=q('.cnProcessor'),model=q('.cnModel');
 const source=q('.cnSource img'),map=q('.cnMap img'),file=q('.cnFile');
 const note=q('.cnNote'),on=q('.cnOn'),first=q('.cnFirst'),hires=q('.cnHires');
 let thumb;
 if(building){
  kind.closest('label').hidden=true;
  q('.cnFit').hidden=q('.cnDelete').hidden=true;
  q('.cnReuse').textContent='Взять фото из '+(config.kind==='depth'?'OpenPose':'Depth');
 }
 if(row){
  file.multiple=true;
  kind.closest('label').hidden=true;
  q('.cnFit').hidden=q('.cnDelete').hidden=true;
  q('.cnReuse').textContent='Взять соседний референс';
  q('.cnMap').hidden=true;
  const settings=document.createElement('details');
  settings.className='cnOptions';
  const heading=document.createElement('summary');heading.textContent='Настройки карты';
  q('.cnBody').append(settings);
  settings.append(heading,model.closest('label'),q('.cnSliders'),q('.cnStages'),q('.cnHint'));
  thumb=document.createElement('img');thumb.alt='';thumb.hidden=true;
  slots.closest('.controlSet').querySelector('.setThumbs').append(thumb);
 }
 const sliders={};
 let photo=null,asset=null,version=0,busy=false,local='',fitPending=false;
 function message(value,error=false){note.textContent=value;note.classList.toggle('problem',error)}
 function display(){
  const pose=kind.value==='openpose';
  q('.cnManual').hidden=!pose;
  q('.cnManual').disabled=busy;
  processor.options[0].textContent=pose?'DWPose':'Depth Anything V2';
  const sdpose=processor.querySelector('[value=sdpose]');
  sdpose.hidden=sdpose.disabled=!pose;
  q('summary b').textContent=pose?'OpenPose':'Depth';
  q('summary small').textContent=on.checked?'× '+sliders.strength.value+' · '+[first.checked?'Первый проход':'',hires.checked?'Upscale':''].filter(Boolean).join(' + '):'Выкл.';
  q('.cnHint').hidden=!hires.checked||Number(sliders.end.value)===100;
  q('.cnMap span').textContent=pose?'Карта позы':'Карта глубины';
  q('.cnRun').disabled=busy||!photo;
  if(row){
   if(!photo)q('summary small').textContent='Не задано';
   else if(busy)q('summary small').textContent='Обработка…';
   else if(!asset)q('summary small').textContent='Проверьте файл';
   q('.cnMap').hidden=!photo;
   q('.cnPair').classList.toggle('empty',!photo);
   q('.cnClear').hidden=!photo;
   q('.cnRun').hidden=!photo||processor.value==='ready';
  }
  q('.cnMap').disabled=!asset;
  q('.cnClear').disabled=!photo;
  q('.cnFit').disabled=!photo||!source.naturalWidth;
  q('.cnSource small').hidden=!source.hidden;
  q('.cnMap small').hidden=!map.hidden;
  q('.cnMap small').textContent=busy?'Обработка…':'После обработки';
  if(thumb){
   thumb.hidden=!asset;
   if(asset&&thumb.src!==source.src)thumb.src=source.src;
   if(!asset)thumb.removeAttribute('src');
  }
  summary();
 }
 function removePhoto(){
  version++;busy=false;photo=asset=null;fitPending=false;
  if(local)URL.revokeObjectURL(local);
  local='';file.value='';
  for(const img of [source,map]){img.hidden=true;img.removeAttribute('src')}
  message('');display();
 }
 async function process(){
  if(!photo)return;
  const ticket=++version;
  busy=true;asset=null;map.hidden=true;map.removeAttribute('src');
  message(processor.value==='sdpose'?'Распознаю позу с помощью SDPose Wholebody…':'Обрабатываю референс…');display();
  try{
   const method=processor.value==='auto'?kind.value:processor.value;
   const body=typeof photo==='string'?await (await fetch(cnUrl(photo))).blob():photo;
   const response=await fetch('/control/process/'+method,{method:'POST',headers:{'X-Session':'TOKEN_HERE'},body});
   const result=await response.json();
   if(ticket!==version||!card.isConnected)return;
   if(!response.ok)throw Error(result.message);
   asset=result;map.src=cnUrl(result.map);map.hidden=false;
   message(method==='ready'?'Карта загружена.':'Карта готова. Нажмите на неё, чтобы увеличить.');
  }catch(e){if(version===ticket)message(e.message,true)}
  finally{if(version===ticket){busy=false;display();if(row)markChanges();host.changed()}}
 }
 const validFile=image=>image.size<=32*1024*1024&&/^image\/(png|jpeg|webp|bmp)$/i.test(image.type);
 function upload(image){
  if(!image||!card.isConnected||row?.querySelector('.sceneBody').disabled)return;
  if(typeof image!=='string'&&!validFile(image)){
   message('Выберите PNG, JPEG, BMP или WebP до 32 МБ.',true);return;
  }
  if(building)card.dispatchEvent(new Event('builderupload'));
  removePhoto();photo=image;local=typeof image==='string'?'':URL.createObjectURL(photo);
  on.checked=true;if(!row&&!building)cnField('Enabled',lab).checked=true;card.open=true;unfold(card);
  fitPending=true;source.src=local||cnUrl(photo);source.hidden=false;
  process();
 }
 function uploadFiles(files){
  if(!row||files.length<2)return upload(files[0]);
  if(row.querySelector('.sceneBody').disabled)return;
  const images=Array.from(files),sets=cnSets(row);
  const start=sets.indexOf(slots.closest('.controlSet'));
  const column=kind.value==='openpose'?0:1;
  const vacant=sets.slice(start+1).map(set=>set.querySelector('.setSlots').children[column]).filter(c=>!c.photo());
  if(images.length-1>vacant.length+sceneSetLimit-sets.length){
   message('В сцене может быть до '+sceneSetLimit+' наборов.',true);return;
  }
  if(!images.every(validFile)){
   message('Выберите PNG, JPEG, BMP или WebP до 32 МБ каждый.',true);return;
  }
  const settings={...card.draft(),source:'',map:''};
  upload(images.shift());
  for(const image of images){
   const next=vacant.shift()||addControlSet(row,{[kind.value]:settings},false).querySelector('.setSlots').children[column];
   next.querySelector('.cnProcessor').value=processor.value;
   next.upload(image);
  }
  target(card);
 }
 card.upload=upload;
 card.uploadReference=image=>{
  if(processor.value==='ready')processor.value=kind.value==='openpose'?poseDetector():'auto';
  upload(image);
 };
 card.photo=()=>photo;
 q('.cnReuse').onclick=()=>{
  const ref=(building?cards().find(c=>c!==card):row?Array.from(slots.children).find(c=>c!==card):cards()[0])?.photo();
  if(!ref){message('Сначала загрузите референс.',true);return}
  upload(ref);
 };
 card.dispose=()=>{version++;if(local)URL.revokeObjectURL(local)};
 card.processing=()=>busy;
 card.draft=()=>({kind:kind.value,model:model.value,enabled:on.checked,first:first.checked,hires:hires.checked,
  ready:processor.value==='ready',detector:kind.value==='openpose'?processor.value:undefined,source:asset?.source||'',map:asset?.map||'',
  strength:+sliders.strength.value,start:+sliders.start.value,end:+sliders.end.value});
 card.values=()=>{
  if(!on.checked)return null;
  let error=busy?'Дождитесь обработки референса.':!asset?'Добавьте референс или отключите пустой блок ControlNet.':
    !cnModels.includes(model.value)?'Обновите список и выберите установленную модель ControlNet.':
    !first.checked&&!hires.checked?'Выберите проход ControlNet.':
    Object.values(sliders).some(el=>!el.checkValidity())?'Проверьте значения силы и интервала ControlNet.':
    +sliders.start.value>=+sliders.end.value?'Начало должно быть раньше конца.':'';
  if(error){
   card.open=true;unfold(card);message(error,true);card.scrollIntoView({block:'center'});
   throw Error(error);
  }
  return {...asset,kind:kind.value,model:model.value,ready:processor.value==='ready',detector:kind.value==='openpose'?processor.value:undefined,first:first.checked,hires:hires.checked,
          strength:+sliders.strength.value,start:+sliders.start.value,end:+sliders.end.value};
 };
 card.addEventListener('focusin',()=>target(card));
 card.addEventListener('pointerdown',()=>target(card));
 card.addEventListener('change',()=>{display();if(row)markChanges()});
 card.ondragover=e=>{e.preventDefault();card.classList.add('dragging')};
 card.ondragleave=e=>{if(!card.contains(e.relatedTarget))card.classList.remove('dragging')};
 card.ondrop=e=>{e.preventDefault();card.classList.remove('dragging');uploadFiles(e.dataTransfer.files)};
 q('.cnUpload').onclick=()=>file.click();
 file.onchange=()=>{uploadFiles(file.files);file.value=''};
 q('.cnSource').onclick=()=>source.hidden?file.click():cnView(source);
 q('.cnMap').onclick=()=>cnView(map);
 source.onload=()=>{
  if(!row&&!building&&fitPending&&cnField('Auto',lab).checked&&card===cards()[0])cnFit(source,lab);
  fitPending=false;display();
 };
 source.onerror=map.onerror=()=>{if(!row)asset=null;display();message('Не удалось открыть референс или карту. Загрузите файл заново.',true)};
 q('.cnFit').onclick=()=>cnFit(source,lab);
 q('.cnClear').onclick=()=>{removePhoto();if(row)markChanges()};
 q('.cnRun').onclick=process;
 q('.cnManual').onclick=()=>{
  if(busy||kind.value!=='openpose')return;
  openPoseMaker(null,false,{
   ref:asset?.source||photo,map:asset?.map,detector:processor.value==='sdpose'?'sdpose':'auto',
   apply(result,method){
    if(!card.isConnected)return;
    if(building)card.dispatchEvent(new Event('builderupload'));
    const changed=result.source!==asset?.source;
    removePhoto();
    asset=result;photo=result.source;
    processor.value=result.source===result.map?'ready':method;
    on.checked=true;
    if(!row&&!building)cnField('Enabled',lab).checked=true;
    fitPending=changed;
    source.src=cnUrl(result.source);map.src=cnUrl(result.map);
    source.hidden=map.hidden=false;
    message('Ручная разметка применена.');display();
    if(row)markChanges();
    host.changed();
   }
  });
 };
 q('.cnPaste').onclick=async()=>{
  try{
   for(const item of await navigator.clipboard.read()){
    const type=item.types.find(t=>t.startsWith('image/'));
    if(type){upload(await item.getType(type));return}
   }
   message('В буфере обмена нет изображения.',true);
  }catch{message('Нажмите Ctrl+V, чтобы вставить изображение.',true)}
 };
 if(!row&&!building)q('.cnDelete').onclick=()=>{
  card.dispose();card.remove();target(null);
  if(!cards().length)cnField('Enabled',lab).checked=false;
  summary();rememberControlSettings(lab);
 };
 kind.value=config.kind||'openpose';
 processor.value=config.ready?'ready':kind.value==='openpose'?poseDetector(config):'auto';
 on.checked=config.enabled!==false;first.checked=config.first??true;hires.checked=!!config.hires;
 cnOptions(model,config.model);
 const depth=kind.value==='depth';
 for(const [key,title,initial,min,max,step] of [['strength','Сила',depth ? .45 : .75,.01,10,.01],['start','Начало, %',0,0,99,1],['end','Конец, %',depth?65:80,1,100,1]]){
  const label=document.createElement('label');
  label.textContent=title;
  const range=document.createElement('input'),num=document.createElement('input');
  range.type='range';num.type='number';
  for(const el of [range,num]){
   el.min=min;el.max=max;el.step=step;el.value=config[key]??initial;el.setAttribute('aria-label',title);label.append(el);
  }
  if(key==='strength')range.max=2;
  num.required=true;num.setAttribute('form','cnCardValues');
  range.oninput=()=>{num.value=range.value;display()};
  num.oninput=()=>{range.value=num.value;display()};
  sliders[key]=num;
  q('.cnSliders').append(label);
 }
 kind.onchange=()=>{
  const pose=kind.value==='openpose';
  if(processor.value!=='ready')processor.value=pose?poseDetector():'auto';
  sliders.strength.value=pose ? .75 : .45;sliders.end.value=pose?80:65;
  sliders.strength.oninput();sliders.end.oninput();
  if(processor.value!=='ready')process();
 };
 processor.onchange=()=>{
  if(kind.value==='openpose'&&processor.value!=='ready')parent.remember('poseDetector',processor.value);
  process();
 };
 if(config.source&&config.map){
  photo=config.source;asset={source:config.source,map:config.map};
  source.src=cnUrl(photo);map.src=cnUrl(config.map);source.hidden=map.hidden=false;
 }
 (slots||cnField('List',lab)).append(card);
 if(!row&&!building)target(card);
 display();
 return card;
}
function cnReset(entries=[],lab=false){
 for(const card of cnCards(null,lab))card.dispose();
 cnField('List',lab).replaceChildren();cnTargets[+lab]=null;
 cnField('Enabled',lab).checked=!!entries.length;
 for(const entry of entries)cnAddCard(entry,null,null,lab);
 if(!entries.length)cnAddCard({},null,null,lab);
 const panel=$(lab?'labControl':'plainControl');
 if(ready&&panel.classList.contains('folded')===!!entries.length)panel.querySelector('.blockToggle').click();
 cnSummary(lab);refreshControls();
}
for(const lab of [false,true]){
 cnField('Refresh',lab).onclick=refreshControls;
 const panel=$(lab?'labControl':'plainControl'),save=panel.querySelector('.saveSet');
 panel.querySelector('.fromLibrary').onclick=()=>openLibrary(null,lab);
 save.onclick=()=>saveSetDialog(cnCards(null,lab),save);
 cnField('Add',lab).onclick=()=>{
  cnField('Enabled',lab).checked=true;
  const card=cnAddCard({kind:cnCards(null,lab).some(c=>c.querySelector('.cnKind').value==='openpose')?'depth':'openpose'},null,null,lab);
  card.scrollIntoView({block:'nearest'});rememberControlSettings(lab);
 };
 cnField('Enabled',lab).onchange=()=>{
  if(cnField('Enabled',lab).checked){
   unfold(cnField('List',lab));
   if(!cnCards(null,lab).length)cnAddCard({},null,null,lab);
   refreshControls();
  }
  cnSummary(lab);rememberControlSettings(lab);
 };
 cnField('Auto',lab).onchange=()=>{
  const img=cnCards(null,lab)[0]?.querySelector('.cnSource img');
  if(cnField('Auto',lab).checked&&img)cnFit(img,lab);
 };
}
document.addEventListener('paste',e=>{
 const lab=!$('labPanel').hidden;
 const row=document.querySelector('.sceneDialog[open]')?.closest('.sceneRow');
 if(document.querySelector('dialog[open]:not(.sceneDialog,#libraryPanel,#taggerPage)')||(!row&&($('libraryPanel').open||$('taggerPage').open))||(!row&&!lab&&$('manualPanel').hidden)||row?.querySelector('.sceneBody').disabled)return;
 const image=Array.from(e.clipboardData.files).find(file=>file.type.startsWith('image/'));
 if(!image)return;
 e.preventDefault();
 const card=row?(row.cnTarget||cnCards(row)[0]||addControlSet(row).querySelector('.cnCard')):(cnTargets[+lab]||cnCards(null,lab)[0]||cnAddCard({},null,null,lab));
 if(row)card.closest('.controlSet').open=true;
 if(row&&!cnModels.length)refreshControls();
 card.upload(image);card.scrollIntoView({block:'nearest'});
});

function updateManualMode(){
 const mode=$('plainMode').value;
 renderSize(true);
 updateProcessing(mode,$('plainHigh'),$('plainExtra'),$('plainDenoise'));
}
const plainPartIds=['plainBase','plainCharacter','plainScene'];
const plainBlocks=[...plainPartIds,'plainEnvironment'];
const plainPositiveIds=[...plainBlocks,'plainPrompt'];
// A string is the last builder result before entering simple mode. Null means builder.
let simpleOrigin='';
function simpleView(){return simpleOrigin!==null}
function setPlainView(origin){
 simpleOrigin=origin;
 const simple=simpleView(),prompt=$('plainPrompt');
 $('plainForm').classList.toggle('simplePrompt',simple);
 $('plainSimple').setAttribute('aria-pressed',String(simple));
 $('plainBuilder').setAttribute('aria-pressed',String(!simple));
 for(const id of plainBlocks)$(id+'Block').hidden=simple;
 const label=simple?'Промпт':'Итоговый промпт';
 prompt.labels[0].textContent=label;
 prompt.placeholder=simple?'Введите промпт или выберите карточку в нижней панели':'Собирается из стиля, персонажа, сцены и окружения';
 const toggle=$('plainPromptBlock').querySelector('.blockToggle');
 toggle.title='Развернуть или свернуть '+label.toLowerCase();
 toggle.setAttribute('aria-label',toggle.title);
 promptTags.refresh(...plainPositiveIds);
 cardDeck.promptCards.refreshView();
}
function enterBuilder(restore=false){
 const prompt=$('plainPrompt');
 if(restore)prompt.value=simpleOrigin;
 else if(prompt.value!==plainPositive()){
  for(const id of plainBlocks)$(id).value=id==='plainBase'?prompt.value:'';
 }
 setPlainView(null);
 host.changed();
}
$('plainSimple').onclick=()=>{
 if(simpleView())return;
 setPlainView($('plainPrompt').value);
 unfold($('plainPrompt'));
};
$('plainBuilder').onclick=()=>{
 if(!simpleView())return;
 const text=$('plainPrompt').value;
 if(text===simpleOrigin||text===plainPositive()){setPlainView(null);return}
 if(cardDeck.promptCards.toBuilder())return;
 if(!plainBlocks.slice(1).some(id=>$(id).value.trim())){enterBuilder();return}
 $('plainTransfer').returnValue='cancel';
 $('plainTransfer').showModal();
};
$('plainTransfer').onclose=()=>{
 const action=$('plainTransfer').returnValue;
 if(action==='base'||action==='restore')enterBuilder(action==='restore');
};
function joinPrompt(...values){
 return values.map(s=>s.trim().replace(/^[,\s]+|[,\s]+$/g,'')).filter(Boolean)
  .reduce((text,part)=>text+(text?/[.!?]$/.test(text)?'\n':', ':'')+part,'');
}
function plainContext(overrides={}){
 return joinPrompt(...plainPartIds.map(id=>overrides[id]??$(id).value));
}
function plainPositive(overrides={}){
 return joinPrompt(plainContext(overrides),overrides.plainEnvironment??$('plainEnvironment').value);
}
function plainInsertion(id,addition){
 const field=$(simpleView()?'plainPrompt':id),current=field.value;
 let value=current,caret=current.length;
 const tags=joinPrompt(addition);
 if(tags){
  if(simpleView()){
   // Keep the surrounding text, including line breaks, weights and alternative groups.
   const pos=field.classList.contains('viewAsTags')?current.length:field.selectionEnd;
   const inside=splitPromptTags(current).find(t=>t.start<pos&&pos<t.end);
   const at=inside?.end??pos,left=current.slice(0,at),right=current.slice(at);
   const before=!left.trim()||/[,\n]\s*$/.test(left)?(left.endsWith(',')?' ':''):/[.!?]\s*$/.test(left)?'\n':', ';
   const after=!right.trim()||/^\s*[,\n]/.test(right)?'':/[.!?]$/.test(tags)?'\n':', ';
   const start=left+before+tags;
   value=start+after+(/[.!?]$/.test(tags)?right.replace(/^[ \t]*,[ \t]*/,'\n'):right);
   caret=start.length;
  }else{
   value=joinPrompt(current,tags);
   caret=value.length;
  }
 }
 const full=simpleView()?value:plainPositive({[id]:value});
 return {field,value,caret,over:full.length>field.maxLength};
}
function insertPlainTags({field,value,caret}){
 if(field.value!==value){
  field.value=value;
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
 }
 unfold(field);
 field.setSelectionRange(caret,caret);
 if(!field.classList.contains('viewAsTags'))field.focus();
}
function rebuildPlainPrompt(){
 $('plainPrompt').value=plainPositive();
 cardDeck.promptCards.sync('plainPrompt');
 promptTags.refresh('plainPrompt');
}
for(const id of [...plainPartIds,'plainEnvironment'])$(id).addEventListener('input',rebuildPlainPrompt);
function restoreLegacyPrompt(){
 // Older drafts kept a fourth, independent prompt. Preserve it in the scene.
 const extra=$('plainPrompt').value;
 if(extra.trim()){
  const field=$(plainPositive()?'plainScene':'plainBase');
  field.value=joinPrompt(field.value,extra);
 }
 rebuildPlainPrompt();
}
function manualFields(){
 const data=Object.fromEntries(new FormData($('plainForm')));
 data.prompt_parts=simpleView()?[data.prompt,'','']:plainPartIds.map(id=>$(id).value);
 data.environment=simpleView()?'':$('plainEnvironment').value;
 return data;
}
const recipeSettings=['seed','w','h','steps','guidance','scale','denoise','refine','upscaler','mode','refine_prompt'];
function fillManual(recipe,picture){
 const form=$('plainForm');
 form.reset();
 for(const name of recipeSettings){
  restoreField(form.elements.namedItem(name),recipe[name]);
 }
 initLoras(plainHiresLoras,recipe.hires_loras||[]);
 plainHiresLoras.querySelector('details').open=!!recipe.hires_loras?.length;
 $('plainReplace').checked=!!recipe.replace_loras;
 $('overrideBox').open=!!recipe.refine_prompt;
 promptTags.refresh('plainOverride');
 fillManualEditor(recipe,picture);
 refreshPlainCount();
 updateManualMode();
}
// The right-hand settings also belong to plainForm. Only a full recipe should reset them.
function fillManualEditor(recipe,picture){
 sourceFrames.plain=picture?{file:picture.file,series:picture.series}:null;
 $('cnAuto').checked=$('cnAuto').defaultChecked;
 cnReset(recipe.controls);
 $('plainNeg').value=recipe.negative??'';
 const parts=recipe.prompt_parts;
 if(parts?.length===plainPartIds.length){
  plainPartIds.forEach((id,i)=>$(id).value=parts[i]);
  $('plainEnvironment').value=recipe.environment??'';
  $('plainPrompt').value=recipe.manual_prompt??recipe.prompt??'';
 }else{
  for(const id of plainBlocks)$(id).value='';
  $('plainPrompt').value=recipe.prompt??'';
  if(parts?.length===4)[...plainPartIds,'plainPrompt'].forEach((id,i)=>$(id).value=parts[i]);
  restoreLegacyPrompt();
 }
 initLoras(plainLoras,recipe.loras||[]);
 plainLoras.querySelector('details').open=!!recipe.loras?.length;
 $('plainRef').hidden=!picture;
 $('plainThumb').hidden=!picture;
 if(picture){
  $('plainThumb').src=pictureUrl(picture);
  $('plainSource').textContent=frameDate(picture)+' · Seed '+recipe.seed;
 }else{
  $('plainThumb').removeAttribute('src');
  $('plainSource').textContent='';
 }
 $('plainWarning').textContent=recipe.warning||'';
 $('plainError').textContent=$('plainStatus').textContent='';
 plainInitialized=true;
 setPlainView(simpleView()?$('plainPrompt').value:null);
 promptTags.refresh('plainNeg');
}
async function loadRecipe(picture,toLab=false,only=false){
 if(!picture)return;
 const version=++recipeVersion;
 $('repeatError').textContent='';
 try{
  const recipe=await call('picture/recipe',{series:picture.series,file:picture.file,trash:!!picture.trash});
  if(version!==recipeVersion)return;
  if(only&&(!recipe.lab_source||recipe.mode!=='base'))throw Error('Выберите исходный кадр без Upscale.');
  if(recipe.backend==='comfy'&&!$('checkpoint').disabled){
   restoreEngine(recipe,{includeSampler:toLab});saveEngine();refreshEngine();
  }
  if(toLab)fillLab(recipe,picture,only||recipe.lab_prompt!=null);
  else fillManual(recipe,picture);
  for(const id of ['detail','gallery'])if($(id).open)$(id).close();
  switchMode(toLab?2:1);
  const prompt=$(toLab?'labPrompt':'plainPrompt');
  unfold(prompt);
  $('workspace').scrollTop=0;
  prompt.focus({preventScroll:true});
  prompt.setSelectionRange(0,0);
 }catch(e){
  if($('detail').open)frameMessage(e.message);
  else if($('gallery').open)$('galleryStatus').textContent=e.message;
  else $('repeatError').textContent=e.message;
 }
}
$('plainThumb').onerror=()=>{$('plainThumb').hidden=true};
$('plainMode').onchange=updateManualMode;
$('plainReset').onclick=()=>{fillManualEditor({});unfold($('plainPrompt'));$('plainPrompt').focus()};
$('repeatTask').onclick=()=>loadRecipe(taskMeta.result);
$('labTask').onclick=()=>loadRecipe(taskMeta.result,true);
function pickLabSource(){
 $('gallery').dataset.pick='lab';
 $('galleryTitle').textContent='Выберите кадр первого прохода';
 return openGallery();
}
$('labPick').onclick=pickLabSource;
$('labThumb').onerror=()=>{$('labThumb').hidden=true};
$('plainForm').onsubmit=async event=>{
 event.preventDefault();
 if(manualSending||$('plainStart').disabled)return;
 const data=manualFields();
 if(!data.prompt.trim()){$('plainError').textContent='Заполните итоговый промпт.';return}
 if(data.prompt.length>$('plainPrompt').maxLength){$('plainError').textContent='Сократите общий промпт до 16 000 знаков.';return}
 const loras=readLoras(plainLoras);
 data.loras=loras;
 if(data.mode==='upscale'){data.hires_loras=readLoras(plainHiresLoras);data.replace_loras=$('plainReplace').checked}
 manualSending=true;projectControls();$('plainStart').disabled=true;
 $('plainStatus').textContent='Отправляю запрос…';$('plainError').textContent='';
 try{
  if($('cnEnabled').checked)data.controls=cnCards().map(c=>c.values()).filter(Boolean);
  const result=await call('manual/start',{...data,...connection()});
  $('plainStatus').textContent='';
  applyTask(result);showTask();
 }catch(e){$('plainError').textContent=e.message;$('plainStatus').textContent=''}
 finally{manualSending=false;projectControls();$('labStart').disabled=$('plainStart').disabled=false;syncShell()}
};
async function init(){
 projectBusy=true;projectControls();
 try{
  // Seed new fields once. Projects, recipes and restored tabs own their text, including empty strings.
  if(!host.draft?.form){
   const base=joinPrompt(parent.readPref('qualityPrompt',''));
   $('template').value=base;
   $('labPrompt').value=base;
   fillManual({prompt:base});
  }
  restoreEngine(host.draft?.engine||await call('engine/get'),{includeSampler:true});
  refreshEngine(30);
  const record=host.project;
  await execute('state');
  if(record&&randomizerDefaults){
   bindProject(record);
   savedForm=JSON.stringify(projectForm());
   projectMessage('Вкладка открыта со стандартными настройками рандомайзера.');
  }else if(record){
   if(!host.first||!state.total||!sameProject(state)){applyProject(record);return}
   bindProject(record);
   savedForm=JSON.stringify({...Object.fromEntries(formFields.map(id=>[id,record.form[id]??''])),
    ...Object.fromEntries([...editorIds,...Object.keys(cardDeck.snapshot()),'scenes','global_loras','randomize_loras','hires_loras'].map(id=>[id,record.form[id]])),
    size_pool:record.form.size_pool??{enabled:false,formats:defaultFormats.map(([w,h])=>({enabled:true,w:String(w),h:String(h)}))},
    batchReplace:!!record.form.batchReplace,batchOverride:record.form.batchOverride||'',enabled:record.form.enabled});
   projectMessage('Показаны настройки последнего запуска.');
  }else{
   savedForm=JSON.stringify(projectForm());
   projectMessage('Сохраните промпты, сцены и настройки под своим названием. Последний проект откроется при запуске.');
  }
  validatePrompts();
 }catch(e){projectMessage(e.message,true)}
 finally{projectBusy=false;projectControls();if(!taskTimer)poll()}
}
// Hide only the content. The underlying inputs stay enabled and retain their values.
function foldable(id,label){
 const block=$(id),head=block.firstElementChild;
 head.classList.add('blockHead');
 block.classList.add('foldable');
 const button=document.createElement('button');
 button.type='button';button.className='blockToggle';
 function set(folded){
  block.classList.toggle('folded',folded);
  button.setAttribute('aria-expanded',String(!folded));
  button.title=(folded?'Развернуть ':'Свернуть ')+label;
  button.setAttribute('aria-label',button.title);
 }
 button.onclick=()=>{
  set(!block.classList.contains('folded'));
  if(ready)parent.remember('fold.'+id,block.classList.contains('folded'));
  if(!catalog&&!block.classList.contains('folded')&&(id==='globalLoraBlock'||id==='hiresLoraBlock'))loadLoras();
  if(!block.classList.contains('folded')&&block.classList.contains('editor'))measure(block.querySelector('textarea').id);
 };
 head.addEventListener('click',e=>{
  if(e.defaultPrevented||e.target.closest('button,input,select,textarea,a,[role=button]'))return;
  const label=e.target.closest('label');
  if(label&&label.control?.tagName!=='TEXTAREA')return;
  e.preventDefault();
  button.click();
 });
 foldRenderers.set(id,set);
 set(parent.readPref('fold.'+id,block.classList.contains('folded')));
 (head.querySelector('h1,h2,h3')||head).prepend(button);
 prepareBlock(block);
}
function unfold(element){
 for(let node=element;node;node=node.parentElement){
  if(node.classList.contains('folded'))node.querySelector('.blockToggle').click();
 }
}
for(const [id,title] of Object.entries({
 mainEdit:'базовый промпт',
 negativeEdit:'общий негативный промпт',
 launchBlock:'запуск',task:'текущую задачу',seriesParams:'параметры генерации',
 globalLoraBlock:'общие LoRA',hiresLoraBlock:'LoRA для Upscale',
 formatBlock:'параметры кадра',hiGroup:'обработку кадра',plainParams:'параметры кадра',
 plainControl:'ControlNet',plainModeBox:'обработку кадра',labText:'тест LoRA',labParams:'параметры кадра',labOptions:'варианты LoRA',
 labControl:'ControlNet в тесте',labModeBox:'обработку кадра',labOutput:'сравнение',vidLoras:'LoRA для видео'
}))foldable(id,title);
for(const id of [...plainPositiveIds,'plainNeg','labPrompt','labNeg']){
 const field=$(id),label=field.labels[0];
 const block=document.createElement('div'),head=document.createElement('div');
 block.className='promptBlock';block.id=id+'Block';
 if(id==='plainNeg')block.classList.add('folded');
 label.before(block);label.classList.remove('gap');head.append(label);block.append(head,field);
 foldable(block.id,label.textContent.toLowerCase());
}
document.addEventListener('invalid',e=>{
 unfold(e.target);
 for(let el=e.target.parentElement;el;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
},true);
// LoRA comparison. Each row is a set. A series of weights expands into separate frames.
let labOriginal=null,labUnlocked=null;
function setLabStage(only){
 const fields=['labW','labH','labSteps','labSeed','labMode'];
 if(only&&!labUnlocked)labUnlocked=fields.map(id=>$(id).value);
 if(!only&&labUnlocked){
  fields.forEach((id,i)=>$(id).value=labUnlocked[i]);
  labUnlocked=null;
 }
 $('labOnly').checked=only;
 $('labStart').formNoValidate=only&&!labOriginal;
 $('labPanel').classList.toggle('hiresOnly',only);
 $('labParams').classList.toggle('hiresOnly',only);
 for(const id of fields.slice(0,4))$(id).readOnly=only;
 if(only){
  $('labMode').value='upscale';
  if(labOriginal){
   for(const [id,key] of [['labW','w'],['labH','h'],['labSteps','steps'],['labSeed','seed']])$(id).value=labOriginal[key]??'';
  }
  if(!$('labRefine').value)$('labRefine').value='15';
 }
 $('labCnHelp').hidden=!only;
 $('labPick').textContent=only&&labOriginal?'Другой исходник из галереи':'Выбрать исходник из галереи';
 $('labPromptTitle').textContent=only?'Промпт Upscale':'Общий промпт';
 $('labVariantsTitle').textContent=only?'Варианты LoRA для Upscale':'Варианты LoRA';
 $('labReferenceText').textContent=only?'Добавить контрольный Upscale без LoRA':'Добавить контрольный кадр без LoRA первого прохода';
 $('labStart').textContent=only?(labOriginal?'Запустить тест Upscale':'Выбрать исходник'):'Запустить тест';

 $('labNotice').hidden=only;
 $('labImport').hidden=only;
 if(only&&labOriginal)unfold($('labHigh'));
 $('labError').textContent='';
 updateLabMode();labSummary();
}
$('labOnly').onchange=()=>{
 setLabStage($('labOnly').checked);
 if($('labOnly').checked&&!labOriginal)pickLabSource();
};
function updateLabMode(){
 const only=$('labOnly').checked,mode=$('labMode').value;
 $('labHigh').disabled=$('labHigh').hidden=mode==='base';
 $('labExtra').hidden=only||mode!=='upscale';
 $('labDenoise').min=mode==='upscale'?'0.01':'0';
 describeSize($('labW').valueAsNumber,$('labH').valueAsNumber,$('labDims'),'lab');
}
function labSummary(){
 const rows=Array.from($('labRows').children);
 let total=0,hasReference=false;
 rows.forEach((row,i)=>{
  const name='Вариант '+(i+1);
  row.querySelector('summary b').textContent=name;
  row.querySelector('select').setAttribute('aria-label',name+' — доступные LoRA');
  row.querySelector('.labRemove').disabled=rows.length===1;
  const entries=readLoras(row);
  const weights=entries.map(l=>weightList(l.weight)),size=Math.max(0,...weights.map(w=>w.length));
  total+=size;
  for(let k=0;k<size&&!hasReference;k++)hasReference=weights.every(w=>Number((w[k]??w[0]??'bad').replace(',','.'))===0);
  row.querySelector('summary span').textContent=entries.length?' · '+entries.map(l=>l.id+' × '+l.weight).join(' · '):'';
 });
 if($('labReference').checked&&!hasReference)total++;
 $('labSummary').dataset.total=total;
 $('labSummary').textContent=$('labOnly').checked&&!labOriginal?'Выберите кадр из галереи':'Кадров в тесте · '+total+'   /   Seed · '+($('labSeed').value||'случайный');
}
function addVariant(entries=[]){
 const row=document.createElement('div');
 row.className='labVariant';
 row.innerHTML='<details class="loraPanel" open><summary><b></b><span></span></summary></details><div class="labActions"><button type="button" class="link labCopy">Дублировать</button><button type="button" class="link danger labRemove">Удалить вариант</button></div>';
 $('labRows').append(row);
 initLoras(row,entries);
 row.querySelector('.labCopy').onclick=()=>{
  const copy=addVariant(readLoras(row));
  row.after(copy);labSummary();
  (copy.querySelector('.loraWeight')||copy.querySelector('summary')).focus();
 };
 row.querySelector('.labRemove').onclick=()=>{row.remove();labSummary()};
 labSummary();
 return row;
}
function weightList(value){
 return value.trim().split(/[\s;]+/).filter(Boolean);
}
function comparisonVariants(){
 const variants=[];
 for(const [i,row] of Array.from($('labRows').children).entries()){
  const entries=readLoras(row),weights=entries.map(e=>weightList(e.weight));
  function fail(why){
   unfold(row);row.querySelector('details').open=true;
   row.scrollIntoView({block:'nearest'});
   throw new Error('Вариант '+(i+1)+'. '+why);
  }
  if(!entries.length)fail('Выберите и добавьте LoRA.');
  const size=Math.max(...weights.map(w=>w.length));
  if(!size||weights.some(w=>w.length!==1&&w.length!==size))fail('Укажите один вес или одинаковое число весов у каждой LoRA.');
  if(weights.some(w=>w.some(v=>!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(v)||Number(v.replace(',','.'))>LORA_MAX_HERE)))fail('Вес должен быть от 0 до LORA_MAX_HERE. Разделяйте веса пробелами.');
  if(size+variants.length>1000)fail('Сократите тест до 1000 кадров.');
  for(let k=0;k<size;k++){
   variants.push(entries.map((entry,j)=>({...entry,weight:weights[j][k]??weights[j][0]})));
  }
 }
 if($('labReference').checked&&!variants.some(v=>v.every(l=>Number(l.weight.replace(',','.'))===0)))variants.unshift([]);
 if(variants.length<2)throw new Error('Для сравнения добавьте второй вес, вариант или контрольный кадр.');
 return variants;
}
$('labAdd').onclick=()=>{unfold($('labOptions'));addVariant().querySelector('summary').focus()};
$('labRoll').onclick=()=>{$('labSeed').value=crypto.getRandomValues(new Uint32Array(1))[0];labSummary()};
$('labForm').addEventListener('input',e=>{
 $('labError').textContent='';
 if(['labMode','labW','labH','labScale'].includes(e.target.id))updateLabMode();
 labSummary();
});
$('labMode').onchange=updateLabMode;
function fillLab(recipe,picture,only=false){
 labUnlocked=null;
 labOriginal=recipe.lab_source?{...recipe.lab_source,w:recipe.w,h:recipe.h,steps:recipe.steps,seed:recipe.seed}:null;
 sourceFrames.lab=picture?{file:(labOriginal||picture).file,series:(labOriginal||picture).series}:null;
 $('labReplace').checked=!!recipe.replace_loras;
 const form=$('labForm');
 for(const name of ['prompt','negative',...recipeSettings]){
  const field=form.elements.namedItem(name);
  restoreField(field,recipe[name]??(name==='mode'?'base':field.defaultValue??''));
 }
 cnReset(recipe.controls,true);
 initLoras(labHiresLoras,recipe.hires_loras||[]);
 labHiresLoras.querySelector('details').open=!!recipe.hires_loras?.length;
 $('labOverrideBox').open=!!recipe.refine_prompt;
 if(only&&recipe.lab_prompt!=null)$('labPrompt').value=recipe.lab_prompt;
 promptTags.refresh('labPrompt','labNeg','labOverride');
 const rows=Array.from($('labRows').children);
 const adapters=(only?(recipe.lab_prompt!=null?recipe.hires_loras:[]):recipe.loras)||[];
 if(adapters.length){
  const key=entries=>JSON.stringify(entries.map(l=>[l.id,weightList(String(l.weight)).map(w=>Number(w.replace(',','.'))),l.trigger||'']));
  const wanted=key(adapters);
  let row=rows.find(r=>{
   const entries=readLoras(r);
   if(key(entries)===wanted)return true;
   if(!only||entries.length!==adapters.length)return false;
   // An individual Upscale result can already be present in a row of several weights.
   const weights=entries.map(l=>weightList(l.weight));
   const n=Math.max(...weights.map(w=>w.length));
   if(n<2||n>1000||weights.some(w=>w.length!==1&&w.length!==n))return false;
   for(let i=0;i<n;i++){
    if(key(entries.map((l,j)=>({...l,weight:weights[j][i]??weights[j][0]})))===wanted)return true;
   }
   return false;
  });
  if(!row){
   row=rows.find(r=>!readLoras(r).length);
   if(row)initLoras(row,adapters);
   else row=addVariant(adapters);
  }
  $('labRows').prepend(row);
  row.querySelector('details').open=true;
 }else if(!rows.length)addVariant();
 if(!adapters.length||picture)$('labReference').checked=true;
 $('labRef').hidden=$('labThumb').hidden=!picture||only&&!labOriginal;
 if(picture){
  const ref=labOriginal||picture;
  $('labThumb').src=pictureUrl(ref);
  $('labSource').textContent=frameDate(ref)+' · Seed '+recipe.seed+(labOriginal?' · '+recipe.w+' × '+recipe.h+'\nПервый проход · '+loraCaption(recipe.loras||[]):'');
 }else $('labThumb').removeAttribute('src');
 const notice=adapters.length?'LoRA первого прохода перенесены в вариант 1.':'Для первого прохода включён контрольный кадр без LoRA.';
 const locked=picture&&recipe.backend==='comfy'&&$('checkpoint').disabled;
 $('labNotice').textContent=[notice,recipe.warning,locked?'Во время генерации общие настройки ComfyUI не меняются. Проверьте их перед стартом.':picture&&recipe.backend==='comfy'?'Модель, сэмплер и шедулер установлены для всех вкладок.':''].filter(Boolean).join(' ');
 $('labError').textContent='';
 unfold($('labPrompt'));unfold($('labOptions'));setLabStage(only);
}
function importManualToLab(){
 try{
  const recipe=manualFields();
  if(!recipe.prompt.trim())throw Error('Сначала заполните промпт в обычной генерации.');
  if(recipe.prompt.length>$('labPrompt').maxLength)throw Error('Сократите общий промпт до 16 000 знаков.');
  recipe.loras=readLoras(plainLoras);
  if(recipe.mode==='upscale'){recipe.hires_loras=readLoras(plainHiresLoras);recipe.replace_loras=$('plainReplace').checked}
  if($('cnEnabled').checked)recipe.controls=cnCards().map(c=>c.values()).filter(Boolean);
  fillLab(recipe);
  switchMode(2);
  $('labPrompt').focus({preventScroll:true});
 }catch(e){
  if($('manualPanel').hidden){unfold($('labPrompt'));$('labNotice').textContent=e.message}
  else $('plainError').textContent=e.message;
 }
}
$('labImport').onclick=importManualToLab;
$('labForm').onsubmit=async e=>{
 e.preventDefault();
 if(manualSending||$('labStart').disabled)return;
 $('labError').textContent='';
 manualSending=true;projectControls();$('labStart').disabled=$('plainStart').disabled=true;
 try{
  const only=$('labOnly').checked;
  if(only&&!labOriginal){await pickLabSource();return}
  const variants=comparisonVariants();
  const data=Object.fromEntries(new FormData(e.currentTarget));
  if(only){
   data.mode='hires_only';
   data.lab_source={series:labOriginal.series,file:labOriginal.file};
  }else if(data.mode==='upscale'){
   data.hires_loras=readLoras(labHiresLoras);data.replace_loras=$('labReplace').checked;
  }
  if($('labCnEnabled').checked)data.controls=cnCards(null,true).filter(c=>!only||c.querySelector('.cnHires').checked).map(c=>c.values()).filter(Boolean);
  const result=await call('lab/start',{...data,variants,...connection()});
  $('labSeed').value=result.accepted.seed;labSummary();
  applyTask(result);showTask();
  if(!$('labOutput').hidden)unfold($('labOutput'));
 }catch(error){unfold($('launchBlock'));$('labError').textContent=error.message}
 finally{manualSending=false;projectControls();$('plainStart').disabled=$('labStart').disabled=false;syncShell()}
};
$('labStop').onclick=async()=>{
 try{applyTask(await call(taskMeta.kind==='manual'?'manual/stop':'lab/stop',{series:taskMeta.series}))}
 catch(e){$('fail').textContent=e.message}
};
function resultCard(series,frame,i,large){
 const picture={series,file:frame.file};
 const tile=document.createElement('article');
 const caption=document.createElement('strong');
 caption.textContent=(i+1)+' · '+loraCaption(frame.loras);
 const open=document.createElement('button');
 open.className='labImage';open.type='button';
 const image=new Image();image.loading='lazy';image.alt=caption.textContent;
 image.onerror=()=>{open.textContent='Кадр больше недоступен';open.disabled=true};
 image.src=pictureUrl(picture);open.append(image);
 open.onclick=()=>large?setLabColumns($('labColumns').value==='1'?'2':'1',i):openComparison(i);
 const repeat=document.createElement('button');
 repeat.type='button';repeat.className='link';repeat.textContent='В обычную генерацию';
 repeat.onclick=()=>{$('labDialog').close();loadRecipe(picture)};
 const test=document.createElement('button');
 test.type='button';test.className='link';test.textContent='В тест LoRA';
 test.onclick=()=>{if($('labDialog').open)$('labDialog').close();loadRecipe(picture,true)};
 const actions=document.createElement('div');actions.className='labActions';actions.append(repeat,test);
 tile.append(caption,open,actions);
 return tile;
}
function updateComparison(meta){
 const grid=$('labGrid');
 if(grid.dataset.series!==meta.series){
  grid.dataset.series=meta.series;grid.replaceChildren();$('labLarge').replaceChildren();
 }
 $('labOutput').hidden=false;
 $('labCaption').textContent=(meta.hires_only?'Только Upscale · Seed ':'Seed ')+meta.seed+' · '+meta.size.replace('x',' × ')+' · Готово '+meta.done+' из '+meta.total;
 if($('labDialog').open)$('labFullTitle').textContent=$('labCaption').textContent;
 $('labFull').disabled=!meta.done;$('labJump').hidden=!meta.done;
 for(let i=grid.children.length;i<meta.frames.length;i++){
  grid.append(resultCard(meta.series,meta.frames[i],i,false));
  $('labLarge').append(resultCard(meta.series,meta.frames[i],i,true));
 }
}
function setLabColumns(n,index=0){
 $('labColumns').value=n;parent.remember('labColumns',n);
 $('labLarge').style.setProperty('--columns',n);
 $('labLarge').classList.toggle('zoomed',n==='1');
 $('labLarge').children[index]?.scrollIntoView({block:'start'});
}
function openComparison(i=0){
 $('labFullTitle').textContent=$('labCaption').textContent;
 $('labDialog').showModal();setLabColumns($('labColumns').value,i);
}
$('labJump').onclick=()=>{unfold($('labOutput'));$('labOutput').scrollIntoView({block:'start'})};
$('labFull').onclick=()=>openComparison();
$('labColumns').onchange=()=>setLabColumns($('labColumns').value);
$('labClose').onclick=()=>$('labDialog').close();
const videoUI=(()=>{
 let image=null, mode='text',models=null,sending=false,lastClip='',loaded='',recipe=null;
 let recentVersion=0;
 const error=e=>$('vidError').textContent=e?.message||'';
 const imageMode=()=>mode==='image';
 const wan14=()=>$('vidProfile').value==='wan14b';
 const selected=()=>$('vidProfile').selectedOptions[0];
 const pro=()=>$('vidProfile').value==='wan5b_pro';
 const wan5=()=>!!selected()?.dataset.cfg;
 const picker=$('vidLoraFile'),loraList=$('vidLoraList');
 let loraFiles=[],loraSets={},loraProfile='';
 const activeLoras=()=>loraSets[$('vidProfile').value]||[];
 const shortFile=file=>file.replace(/^video[\\/]/i,'').replace(/\.safetensors$/i,'');
 function updatePicker(){
  const used=new Set(activeLoras().map(item=>item.file));
  const available=new Map(loraFiles.filter(item=>!used.has(item.file)).map(item=>[item.file,item]));
  const groups=['Пары H + L','Один этап','Другие LoRA'].map(label=>{
   const group=document.createElement('optgroup');group.label=label;return group;
  });
  for(const item of available.values()){
   const paired=wan14()&&available.has(item.partner);
   if(paired&&item.stage==='low')continue;
   const stage=wan14()?item.stage:'both';
   const prefix=paired?'H + L · ':stage==='high'?'H · ':stage==='low'?'L · ':'';
   const option=new Option(prefix+shortFile(item.file),item.file);
   option.title=paired?item.file+' + '+item.partner:item.file;
   groups[paired?0:stage==='both'?2:1].append(option);
  }
  const hint=!models?'Загрузка…':available.size?'Выберите LoRA':used.size?'Все LoRA добавлены':'Нет доступных LoRA';
  picker.replaceChildren(new Option(hint,''));
  for(const group of groups)if(group.children.length)picker.append(group);
  picker.disabled=!models||!available.size;
  $('vidLoraCount').textContent=used.size?'· '+used.size:'';
  $('vidLoraHint').textContent=wan14()?'H — начало генерации, L — детализация. Парные файлы добавляются вместе.':
   'Выбирайте LoRA, совместимые с '+(wan5()?'Wan 5B':'LTX-Video')+'.';
 }
 function renderLoras(){
  loraProfile=$('vidProfile').value;
  updatePicker();
  loraList.replaceChildren(...activeLoras().map((item,index)=>{
   const row=$('vidLoraRow').content.firstElementChild.cloneNode(true);
   const name=row.querySelector('.vidLoraName'),stage=row.querySelector('select');
   const weight=row.querySelector('input'),remove=row.querySelector('button');
   const missing=models&&!loraFiles.some(f=>f.file===item.file);
   name.textContent=(missing?'Недоступна · ':'')+shortFile(item.file);
   name.title=item.file;name.classList.toggle('problem',!!missing);
   stage.parentElement.hidden=!wan14();
   stage.value=item.stage;stage.onchange=()=>{item.stage=stage.value};
   weight.value=item.weight??'';
   weight.oninput=()=>{item.weight=Number.isFinite(weight.valueAsNumber)?weight.valueAsNumber:null};
   for(const [element,label] of [[stage,'Этап'],[weight,'Сила'],[remove,'Убрать']])
    element.setAttribute('aria-label',label+' · '+item.file);
   remove.onclick=()=>{activeLoras().splice(index,1);renderLoras()};
   return row;
  }));
 }
 picker.onchange=()=>{
  const item=loraFiles.find(f=>f.file===picker.value);
  if(!item)return;
  const entries=loraSets[loraProfile]??=[];
  for(const file of [item.file,wan14()&&item.partner]){
   if(!file||entries.some(e=>e.file===file))continue;
   const stage=wan14()?loraFiles.find(f=>f.file===file).stage:'both';
   entries.push({file,stage,weight:1});
  }
  renderLoras();
 };
 $('vidLoraRefresh').onclick=()=>refresh();
 function cfgHint(){
  $('vidCfgHint').textContent=$('vidCfg').valueAsNumber===1
   ?'При CFG 1 негативный промпт не влияет на результат.'
   :'Сила влияния промпта. Для более мягких цветов попробуйте 3,5–4.';
 }
 function setNegative(text){
  $('vidNegative').value=text;
  $('vidNegative').focus();
 }
 $('vidNegativeDefault').onclick=()=>setNegative($('vidNegative').defaultValue);
 $('vidNegativeClear').onclick=()=>setNegative('');
 $('vidCfg').oninput=cfgHint;
 let beforePreset=null;
 function currentPreset(){
  return {mode,size:$('vidSize').value,frames:$('vidFrames').value,fps:$('vidFps').value,cfg:$('vidCfg').value};
 }
 function smallSize(){
  if(!image)return '640x384';
  const aspect=image.width/image.height;
  return aspect>1.3?'640x384':aspect<1/1.3?'384x640':'512x512';
 }
 function availability(){
  const profile=models?.[$('vidProfile').value],missing=profile?.missing||[];
  $('vidStart').disabled=!!(sending||!profile||missing.length);
  if(profile){
   $('vidReady').classList.toggle('problem',!!missing.length);
   $('vidReady').textContent=missing.length?'Проверьте компоненты ComfyUI и обновите список\n'+missing.join('\n'):'Модель готова';
  }
 }
 function update(){
  if(loraProfile!==$('vidProfile').value)renderLoras();
  const [w,h]=$('vidSize').value.split('x').map(Number),wan=wan5()||wan14();
  $('vidNegativePanel').hidden=$('vidCfgPanel').hidden=!wan5();
  $('vidNegative').disabled=$('vidCfg').disabled=!wan5();
  $('vidStepsLabel').hidden=$('vidSteps').disabled=!pro();
  if(wan5())cfgHint();
  if(wan14())mode='image';
  $('vidText').disabled=wan14();
  $('vidText').ariaPressed=String(!imageMode());$('vidImage').ariaPressed=String(imageMode());
  $('vidInput').hidden=!imageMode();$('vidStrengthLabel').hidden=wan;
  $('vidPercent').value=Math.round($('vidStrength').value*100)+'%';
  const seconds=Number($('vidFrames').value)/Number($('vidFps').value);
  const steps=pro()?('UniPC · шагов '+($('vidSteps').value||'—')):wan14()?'4 шага · LightX2V':wan?'20 шагов':'8 шагов';
  $('vidSummary').textContent=(Number.isFinite(seconds)?seconds.toFixed(2)+' с · ':'')+steps+' · MP4';
  const canvas=$('vidCanvas');
  canvas.hidden=$('vidClear').hidden=!image;
  if(image){
   canvas.width=w;canvas.height=h;
   const scale=Math.max(w/image.width,h/image.height),cw=w/scale,ch=h/scale;
   canvas.getContext('2d').drawImage(image,(image.width-cw)/2,(image.height-ch)/2,cw,ch,0,0,w,h);
   $('vidCrop').textContent=image.width+' × '+image.height+' → '+w+' × '+h+' · по центру';
  }else{
   $('vidCrop').textContent=(wan14()?'Для Wan 14B нужен первый кадр. ':'')+'Перетащите картинку сюда или вставьте из буфера обмена.';
   $('vidSourceName').textContent='Первый кадр';
  }
  availability();
 }
 let still=null,selection=0,uploading=false;
 function clear(){++selection;uploading=false;image?.close();image=null;still=null;update()}
 async function select(file,name){
  if(!file)return;
  const seq=++selection;
  uploading=true;
  try{
   if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>32*1024*1024)throw Error('Выберите PNG, JPEG или WebP до 32 МБ.');
   const next=await createImageBitmap(file);
   if(seq!==selection){next.close();return}
   const response=await fetch('/studio/video-image',{method:'POST',headers:{'X-Session':'TOKEN_HERE'},body:file});
   const saved=await response.json();
   if(seq!==selection){next.close();return}
   if(!response.ok){next.close();throw Error(saved.message)}
   still={key:saved.key,name:name||file.name};
   image?.close();image=next;mode='image';
   $('vidSourceName').textContent=name||file.name;
   const options=Array.from($('vidSize').options).filter(o=>!o.value.includes('1280'));
   const diff=o=>{const [w,h]=o.value.split('x');return Math.abs(Math.log((w/h)/(image.width/image.height)))};
   $('vidSize').value=wan14()?smallSize():options.sort((a,b)=>diff(a)-diff(b))[0].value;
   error();update();host.changed();
  }catch(e){if(seq===selection)error(e)}
  finally{if(seq===selection)uploading=false}
 }
 async function fromPicture(p){
  for(const id of ['detail','gallery'])if($(id).open)$(id).close();
  switchMode(3);mode='image';clear();
  try{
   const r=await fetch(pictureUrl(p));
   if(!r.ok)throw Error('Кадр больше недоступен.');
   await select(await r.blob(),p.file);
   $('vidPrompt').focus();
  }catch(e){error(e)}
 }
 let checking=null,retryAfter=0,launchPending=false;
 function refresh(force=false){
  if(checking)return force===true?checking.then(()=>refresh()):checking;
  models=null;availability();
  picker.disabled=$('vidLoraRefresh').disabled=true;
  $('vidReady').classList.remove('problem');
  $('vidReady').textContent='Проверяю модели…';
  checking=call('video/info').then(result=>{
   models=result.models;loraFiles=result.loras||[];renderLoras();availability();
  }).catch(e=>{
   retryAfter=Date.now()+3000;
   $('vidReady').textContent=e.message;$('vidReady').classList.add('problem');
  }).finally(()=>{checking=null;$('vidLoraRefresh').disabled=false;syncShell()});
  syncShell();
  return checking;
 }
 function ensureReady(){
  if(!models&&host.active()&&!$('videoPanel').hidden)refresh();
 }
 async function launch(){
  if(sending||launchPending)return;
  launchPending=true;
  try{
   // Only retry discovery. Never resubmit a generation request automatically.
   if($('vidStart').disabled)await refresh();
   if(!host.active()||$('videoPanel').hidden||document.querySelector('dialog[open]'))return;
   if($('vidStart').disabled){host.notify($('vidReady').textContent);return}
   $('vidStart').click();
  }finally{launchPending=false}
 }
 async function load(name){
  if(!name||name===loaded)return;
  loaded=name;
  $('vidResults').hidden=false;
  $('vidDownload').href=$('vidPlayer').src='/video/TOKEN_HERE/'+name;
  $('vidDownload').download=name;
  recipe=null;$('vidRestore').disabled=true;$('vidMeta').textContent=$('vidDescription').textContent='';
  try{
   const p=await call('video/recipe',{name});
   if(name!==loaded)return;
   recipe=p;$('vidRestore').disabled=false;
   const meta=[p.size,p.frames+' кадров',p.fps+' FPS','Seed '+p.seed];
   let description=p.prompt;
   const option=Array.from($('vidProfile').options).find(o=>o.value===p.profile);
   if(option)meta.unshift(option.textContent);
   if(option?.dataset.cfg){
    if(p.steps!=null)meta.push('UniPC · шагов '+p.steps);
    if(p.cfg!=null)meta.push('CFG '+p.cfg);
    description+=p.negative==null
     ?'\n\nВ этом ролике CFG и негативный промпт не сохранены. При восстановлении применятся новые значения по умолчанию.'
     :'\n\nНегативный промпт\n'+(p.negative||'Пусто');
   }
   $('vidDescription').textContent=description;
   $('vidMeta').textContent=meta.join(' · ');
  }catch(e){if(name===loaded)error(e)}
 }
 function releaseClip(){
  const player=$('vidPlayer');
  player.pause();player.removeAttribute('src');player.load();
  $('vidDownload').removeAttribute('href');
  $('vidRestore').disabled=true;
  $('vidMeta').textContent=$('vidDescription').textContent='';
  loaded='';recipe=null;
 }
 async function recent(preferred){
  const version=++recentVersion;
  try{
   const list=$('vidRecent'), {files}=await call('video/recent');
   if(version!==recentVersion)return;
   list.replaceChildren(...files.map(f=>new Option(new Date(f.mtime*1000).toLocaleString('ru-RU'),f.name)));
   if(!files.length){releaseClip();lastClip='';$('vidResults').hidden=true;return}
   if(files.some(f=>f.name===(preferred||loaded)))list.value=preferred||loaded;
   await load(list.value);
  }catch(e){error(e)}
 }
 $('vidDelete').onclick=async e=>{
  const button=$('vidDelete'),list=$('vidRecent'),name=loaded;
  if(!name||name!==list.value||button.disabled||e.detail>1)return;
  const next=(list.options[list.selectedIndex+1]||list.options[list.selectedIndex-1])?.value;
  ++recentVersion;
  button.disabled=list.disabled=true;
  releaseClip();
  try{
   await call('video/delete',{name});
   if(lastClip===name)lastClip='';
   await recent(next);
  }catch(err){
   await recent(name);error(err);
  }finally{button.disabled=list.disabled=false}
 };
 function sync(clip){
  if(!models&&Date.now()>=retryAfter)ensureReady();
  availability();
  const next=taskMeta.job?.tab===host.id&&taskMeta.clip||clip;
  if(next&&next!==lastClip&&!$('videoPanel').hidden){lastClip=next;recent(lastClip)}
 }
 $('vidRestore').onclick=()=>{
  if(!recipe)return;
  beforePreset=['wan14b','wan5b_pro'].includes(recipe.profile)?(beforePreset||currentPreset()):null;
  for(const key of ['Profile','Size','Frames','Fps','Strength','Seed','Prompt'])$('vid'+key).value=recipe[key.toLowerCase()];
  loraSets[recipe.profile]=structuredClone(recipe.loras||[]);
  renderLoras();
  if(wan5()){
   $('vidNegative').value=recipe.negative??$('vidNegative').defaultValue;
   $('vidCfg').value=recipe.cfg??selected().dataset.cfg;
   if(pro())$('vidSteps').value=recipe.steps??selected().dataset.steps;
  }
  mode=recipe.mode;clear();error(imageMode()?Error('Прикрепите первый кадр повторно.'):null);
 };
 $('vidRecent').onchange=e=>load(e.target.value);
 $('vidRefresh').onclick=()=>{refresh();recent()};
 $('vidFolder').onclick=()=>call('video/folder').catch(error);
 $('vidText').onclick=()=>{mode='text';update()};
 $('vidImage').onclick=()=>{mode='image';update()};
 $('vidClear').onclick=clear;
 $('vidBrowse').onclick=()=>$('vidFile').click();
 $('vidFile').onchange=e=>{select(e.target.files[0]);e.target.value=''};
 $('vidGallery').onclick=()=>{
  if(projectBusy||pictureBusy)return;
  $('gallery').dataset.pick='video';
  $('galleryTitle').textContent='Первый кадр видео';
  openGallery();
 };
 $('gallery').addEventListener('close',()=>{delete $('gallery').dataset.pick;$('galleryTitle').textContent='Галерея'});
 $('vidExample').onclick=()=>{$('vidPrompt').value=imageMode()?'The camera slowly moves closer. A gentle breeze creates subtle natural movement. Soft light shifts across the scene in one smooth continuous shot.':"A small red fox trots through a snowy pine forest at sunrise. Its ears twitch and its tail sways with every step. Powdery snow scatters beneath its paws. The camera tracks smoothly alongside the fox at eye level, with soft golden light streaming between the trees."};
 $('vidProfile').onchange=()=>{
  const size=$('vidSize'),frames=$('vidFrames'),fps=$('vidFps');
  if(beforePreset){
   mode=image?'image':beforePreset.mode;
   size.value=beforePreset.size;frames.value=beforePreset.frames;fps.value=beforePreset.fps;
   $('vidCfg').value=beforePreset.cfg;
   beforePreset=null;
  }
  if(wan14()||pro()){
   beforePreset=currentPreset();
   mode='image';fps.value=16;
   if(pro()){
    frames.value=49;
    $('vidCfg').value=selected().dataset.cfg;
    $('vidSteps').value=selected().dataset.steps;
   }else{
    size.value=smallSize();frames.value=33;
   }
  }
  error();update();
 };
 for(const id of ['vidSize','vidFps','vidFrames','vidStrength','vidSteps'])$(id).oninput=update;
 document.addEventListener('paste',e=>{
  if(!$('videoPanel').hidden&&!document.querySelector('dialog[open]')&&e.clipboardData?.files.length){
   e.preventDefault();select(e.clipboardData.files[0]);
  }
 });
 const drop=$('vidDrop');
 drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
 drop.ondragleave=()=>drop.classList.remove('over');
 drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');select(e.dataTransfer.files[0])};
 $('videoForm').onsubmit=async e=>{
  e.preventDefault();if(sending||$('vidStart').disabled)return;
  try{
   sending=true;error();availability();
   if(imageMode()&&!image){
    error(Error(wan14()?'Загрузите первый кадр для Wan 2.2 I2V 14B.':'Загрузите первый кадр или выберите «Из текста».'));
    $('vidBrowse').focus();return;
   }
   const p={mode,profile:$('vidProfile').value,loras:structuredClone(activeLoras()),prompt:$('vidPrompt').value,size:$('vidSize').value,
    seed:$('vidSeed').value,fps:Number($('vidFps').value),frames:Number($('vidFrames').value),strength:Number($('vidStrength').value)};
   if(wan5()){
    p.negative=$('vidNegative').value;
    p.cfg=$('vidCfg').valueAsNumber;
    if(pro())p.steps=$('vidSteps').valueAsNumber;
   }
   if(imageMode())p.image=$('vidCanvas').toDataURL('image/png');
   applyTask(await call('video/start',p));
   $('railDock').scrollTop=0;
  }catch(e){error(e);refresh()}finally{sending=false;availability()}
 };
 async function restore(data){
  if(!data)return;
  mode=data.mode;lastClip=data.lastClip||'';loaded='';beforePreset=data.beforePreset||null;
  loraSets=structuredClone(data.loras||{});loraProfile='';
  still=data.still;update();
  if(!still)return;
  const seq=++selection;
  try{
   const response=await fetch('/studio/video-image/TOKEN_HERE/'+still.key);
   if(!response.ok)throw Error('Не удалось открыть сохранённый первый кадр.');
   const next=await createImageBitmap(await response.blob());
   if(seq!==selection){next.close();return}
   image=next;$('vidSourceName').textContent=still.name;update();
  }catch(e){if(seq===selection)error(e)}
 }
 return {sync,fromPicture,restore,launch,ensureReady,refresh,
  status:()=>checking?'':models?'ok':$('vidReady').classList.contains('problem')?'error':'',
  uploading:()=>uploading,snapshot:()=>({mode,still,lastClip:loaded||lastClip,beforePreset,loras:structuredClone(loraSets)}),
  restoreMode(value){mode=value;update()},show(){update();refresh();recent(lastClip)},hide(){$('vidPlayer').pause()}};
})();
updateLabMode();
CARDS_JS
STUDIO_JS
document.documentElement.dataset.theme=parent.document.documentElement.dataset.theme;
updateThemeTitle();
init().then(async()=>{restorePreferences();await restoreTab(host.draft);promptTags.refresh(...tabText);studioReady()});
