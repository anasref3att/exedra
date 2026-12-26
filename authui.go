package main

import (
	"net/http"
	"strings"
)

// The two screens are built from the same tokens as the app: the same canvas,
// the same type, the same hairline, one accent button and nothing else.
const authPageCSS = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#08090b;color:#ededf0}
body{font:400 13px/1.5 "Inter Variable",Inter,system-ui,-apple-system,"Segoe UI",sans-serif;
 display:flex;align-items:center;justify-content:center;padding:24px}
form{width:100%;max-width:352px}
.brand{font:600 11px/1 "Inter Variable",Inter,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#9a9ba3}
h1{margin:18px 0 0;font:600 20px/1.25 "Inter Variable",Inter,sans-serif;letter-spacing:-.01em}
p.lede{margin:6px 0 0;font-size:12.5px;line-height:1.6;color:#9a9ba3}
label{display:block;margin:16px 0 8px;font:500 11px/1 "Inter Variable",Inter,sans-serif;
 letter-spacing:.08em;text-transform:uppercase;color:#9a9ba3}
label.first{margin-top:26px}
input{width:100%;height:40px;padding:0 12px;border:1px solid rgba(255,255,255,.08);border-radius:10px;
 background:transparent;color:#ededf0;font:400 13px/1 "Inter Variable",Inter,sans-serif;outline:none}
input:focus{border-color:rgba(255,255,255,.22)}
button{margin-top:22px;width:100%;height:40px;border:0;border-radius:10px;background:#ededf0;color:#08090b;
 font:600 13px/1 "Inter Variable",Inter,sans-serif;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
.err{margin-top:12px;font-size:12px;line-height:1.5;color:#c6c7cd;min-height:18px}
.alt{margin-top:18px;font-size:12px;line-height:1.6;color:#9a9ba3}
.alt a{color:#c6c7cd;text-decoration:underline;text-underline-offset:3px}
`

func authPage(title, heading, lede, action, altHTML, claim string) string {
	var b strings.Builder
	b.WriteString("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">")
	b.WriteString("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">")
	b.WriteString("<meta name=\"theme-color\" content=\"#08090B\"><title>" + title + "</title>")
	b.WriteString("<link rel=\"icon\" href=\"/favicon.ico\">")
	b.WriteString("<style>" + authPageCSS + "</style></head><body><form id=\"f\">")
	b.WriteString("<div class=\"brand\">Exedra</div><h1>" + heading + "</h1>")
	if lede != "" {
		b.WriteString("<p class=\"lede\">" + lede + "</p>")
	}
	b.WriteString("<label class=\"first\" for=\"email\">Email</label>")
	b.WriteString("<input id=\"email\" type=\"email\" autocomplete=\"email\" autocapitalize=\"off\" spellcheck=\"false\">")
	b.WriteString("<label for=\"password\">Password</label>")
	b.WriteString("<input id=\"password\" type=\"password\" autocomplete=\"current-password\">")
	b.WriteString("<button id=\"go\" type=\"submit\">" + action + "</button>")
	b.WriteString("<div class=\"err\" id=\"err\"></div>")
	b.WriteString("<div class=\"alt\">" + altHTML + "</div>")
	b.WriteString("</form><script>")
	b.WriteString("var CLAIM=" + jsString(claim) + ";")
	b.WriteString(`var f=document.getElementById('f'),e=document.getElementById('err'),go=document.getElementById('go');
f.addEventListener('submit',async function(ev){
  ev.preventDefault(); e.textContent=''; go.disabled=true;
  var body={email:document.getElementById('email').value.trim(),password:document.getElementById('password').value};
  if(CLAIM){body.claim=CLAIM;}
  try{
    var r=await fetch(CLAIM?'/api/auth/signup':'/api/auth/'+(document.body.dataset.mode==='signup'?'signup':'signin'),
      {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(r.ok){location.replace('/');return;}
    var t=(await r.text()).trim();
    e.textContent=t||'that did not work';
  }catch(x){e.textContent='the relay did not answer';}
  go.disabled=false;
});`)
	b.WriteString("</script></body></html>")
	return b.String()
}

func jsString(s string) string {
	if s == "" {
		return `''`
	}
	return `'` + strings.ReplaceAll(strings.ReplaceAll(s, `\`, `\\`), `'`, `\'`) + `'`
}

func (r *Room) handleSigninPage(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	page := authPage("Sign in - Exedra", "Sign in", "Your room, your agents, your memory.",
		"Sign in", `No account yet? <a href="/signup">Create one</a>`, "")
	page = strings.Replace(page, "<body>", `<body data-mode="signin">`, 1)
	w.Write([]byte(page))
}

func (r *Room) handleSignupPage(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if r.accountCount() == 0 {
		// before the first account this page does not exist: only the claim link does
		http.Error(w, "this relay is not open yet", http.StatusForbidden)
		return
	}
	page := authPage("Create account - Exedra", "Create your account", "",
		"Create account", `Already have one? <a href="/signin">Sign in</a>`, "")
	page = strings.Replace(page, "<body>", `<body data-mode="signup">`, 1)
	w.Write([]byte(page))
}
