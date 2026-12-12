try { const th = localStorage.getItem('theme'); if (th === 'light' || th === 'dark') document.documentElement.dataset.theme = th; } catch {}
const form = document.getElementById('f');
const pw = document.getElementById('pw');
const msg = document.getElementById('msg');
const btn = document.getElementById('go');
const pt = (navigator.language || '').toLowerCase().startsWith('pt');
let lang = pt ? 'pt' : 'en';
try { const s = localStorage.getItem('lang'); if (s === 'en' || s === 'pt') lang = s; } catch {}
const S = {
  en: { priv: 'Private preview', pw: 'Password', go: 'Enter', wrong: 'That password isn\'t right.', rate: 'Too many tries. Wait a few minutes.', err: 'Something went wrong. Try again.', pill: 'Test · AI draft' },
  pt: { priv: 'Prévia privada', pw: 'Senha', go: 'Entrar', wrong: 'Senha incorreta.', rate: 'Muitas tentativas. Espere alguns minutos.', err: 'Algo deu errado. Tente de novo.', pill: 'Teste · rascunho de IA' }
}[lang];
document.documentElement.lang = lang === 'pt' ? 'pt-BR' : 'en';
document.getElementById('h').textContent = S.priv;
document.getElementById('lbl').textContent = S.pw;
document.getElementById('pill').textContent = S.pill;
btn.textContent = S.go;
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  msg.textContent = '';
  btn.disabled = true;
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
    if (r.ok) { location.replace('/'); return; }
    msg.textContent = r.status === 429 ? S.rate : r.status === 401 ? S.wrong : S.err;
  } catch { msg.textContent = S.err; }
  btn.disabled = false;
  pw.focus();
});
