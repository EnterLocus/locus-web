import labels from './places.json';
import messages from './messages.json';

export const languages={
  en:'English','zh-Hans':'简体中文','zh-Hant':'繁體中文',ja:'日本語',ko:'한국어',
  de:'Deutsch',fr:'Français',es:'Español',
} as const;
export type Locale=keyof typeof languages;
export type Choice=Locale|'system';
const key='locus-web.language';
const locales=Object.keys(languages) as Locale[];
const strings:Record<string,string[]>={...labels,...messages};

export function detectLanguage(list:readonly string[]):Locale {
  for (const tag of list) {
    const lower=tag.toLowerCase().replaceAll('_','-');
    const lang=lower.split('-')[0];
    if (lang==='zh') {
      if (lower.includes('-hans')) return 'zh-Hans';
      return /-(tw|hk|mo|hant)\b/.test(lower)?'zh-Hant':'zh-Hans';
    }
    if(locales.includes(lang as Locale)) return lang as Locale;
  }
  return 'en';
}

function preference():Choice {
  try {
    const choice=localStorage.getItem(key) as Locale;
    if(locales.includes(choice)) return choice;
  } catch { /* Storage is optional. */ }
  return 'system';
}

export let languageChoice=preference();
export let language:Locale='en';
let column=-1;

export function setLanguage(choice:Choice,save=true){
  languageChoice=choice;
  language=choice==='system' ? detectLanguage(navigator.languages?.length?navigator.languages:[navigator.language||'en']) : choice;
  column=locales.indexOf(language)-1;
  if (typeof document!=='undefined') document.documentElement.lang=language;
  if(save) {
    try { localStorage.setItem(key,choice); } catch { /* In-memory choice remains usable. */ }
  }
}

if(typeof document!=='undefined')setLanguage(languageChoice,false);

export function t(key:string):string {
  if(column<0 || !Object.hasOwn(strings,key)) return key;
  return strings[key][column] || key;
}

export function shortNames(name:string):string[] {
  return [name,...(Object.hasOwn(strings,name)?strings[name]:[])];
}

export const escapeHtml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const html=(key:string)=>escapeHtml(t(key));

// Translate complete text nodes and accessibility labels in newly mounted
// UI templates. Keep original text for the persistent HUD. Never rewrite
// a URL, translation selector, keycap, credit line, or a saved scene name.
const originals=new WeakMap<Node,Map<string,string>>();
function translate(node:Node,field:string,value:string) {
  const original=originals.get(node)?.get(field) ?? value;
  if(!Object.hasOwn(strings,original.trim()))return value;
  let attrs=originals.get(node);
  if(!attrs){attrs=new Map(); originals.set(node,attrs);}
  attrs.set(field,original);
  return original.replace(original.trim(),()=>t(original.trim()));
}
export function translateUI(root:Element) {
  if(root.matches('[data-verbatim],svg,kbd,option,.locus-credit-line'))return;
  for(const key of ['aria-label','title','placeholder']){
    const value=root.getAttribute(key);
    if(value)root.setAttribute(key,translate(root,key,value));
  }
  for(const node of root.childNodes) {
    if(node instanceof Element)translateUI(node);
    else if (node.nodeType===Node.TEXT_NODE && node.nodeValue?.trim()) {
      const next=translate(node,'text',node.nodeValue);
      if(next!==node.nodeValue)node.nodeValue=next;
    }
  }
}
