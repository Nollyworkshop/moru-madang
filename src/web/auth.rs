//! 외부 접속 잠금: GitHub OAuth(+ 허용 계정 allowlist) 및 간편 패스코드 인증.
//!
//! - `AuthConfig::default()`는 인증 꺼짐 (로컬 `127.0.0.1` 사용 시).
//! - 패스코드(`MADANG_PASSCODE`) 또는 GitHub OAuth(`MADANG_GITHUB_CLIENT_ID` +
//!   `MADANG_GITHUB_CLIENT_SECRET` + `MADANG_ALLOWED_USERS`)가 하나라도 켜지면
//!   모든 `/api/*`와 `/`가 세션 쿠키(`HttpOnly; SameSite=Lax`)를 요구한다.

use crate::model::Agent;
use axum::http::header::{AUTHORIZATION, COOKIE, SET_COOKIE};
use axum::http::HeaderMap;
use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const SESSION_COOKIE: &str = "madang_session";
const OAUTH_STATE_COOKIE: &str = "madang_oauth_state";
const SESSION_TTL_SECS: u64 = 7 * 24 * 3600; // 7일

#[derive(Clone)]
pub struct GitHubOAuthConfig {
    pub client_id: String,
    pub client_secret: String,
    /// 허용할 GitHub 사용자 로그인 목록 (소문자 정규화). 비어 있으면 로그인을 거부한다.
    pub allowed_users: Vec<String>,
    /// 콜백 기준 공개 URL (선택, 예: https://madang.example.com)
    pub public_url: Option<String>,
}

impl fmt::Debug for GitHubOAuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GitHubOAuthConfig")
            .field("client_id", &self.client_id)
            .field("client_secret", &"<redacted>")
            .field("allowed_users", &self.allowed_users)
            .field("public_url", &self.public_url)
            .finish()
    }
}

#[derive(Clone, Default)]
pub struct AuthConfig {
    pub local_dev: bool,
    pub passcode: Option<String>,
    pub github_oauth: Option<GitHubOAuthConfig>,
    /// 에이전트 전용 Bearer 토큰 목록 `(Agent, token)`.
    pub agent_tokens: Vec<(Agent, String)>,
}

impl fmt::Debug for AuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let agents: Vec<&'static str> = self.agent_tokens.iter().map(|(a, _)| a.as_str()).collect();
        f.debug_struct("AuthConfig")
            .field("passcode", &self.passcode.as_ref().map(|_| "<redacted>"))
            .field("github_oauth", &self.github_oauth)
            .field("agent_tokens_for", &agents)
            .finish()
    }
}

/// `mochi:tok1,muse:tok2,duet:tok3,moru:tok4` 형식의 에이전트 토큰 문자열을 파싱한다.
pub fn parse_agent_tokens(raw: &str) -> Vec<(Agent, String)> {
    let mut out = Vec::new();
    for part in raw.split(',') {
        let Some((a, tok)) = part.split_once(':') else {
            continue;
        };
        let tok = tok.trim();
        if tok.is_empty() {
            continue;
        }
        if let Ok(agent) = a.trim().parse::<Agent>() {
            if agent != Agent::All {
                out.push((agent, tok.to_string()));
            }
        }
    }
    out
}

impl AuthConfig {
    pub fn is_enabled(&self) -> bool {
        self.passcode.is_some() || self.github_oauth.is_some() || !self.agent_tokens.is_empty()
    }

    pub fn verify_passcode(&self, candidate: &str) -> bool {
        let Some(expected) = self.passcode.as_deref() else {
            return false;
        };
        constant_time_eq(expected.as_bytes(), candidate.as_bytes())
    }

    pub fn verify_agent_token(&self, candidate: &str) -> Option<Agent> {
        for (agent, expected) in &self.agent_tokens {
            if constant_time_eq(expected.as_bytes(), candidate.as_bytes()) {
                return Some(*agent);
            }
        }
        None
    }
}

#[derive(Clone)]
struct Session {
    user: String,
    expires_at: u64,
}

#[derive(Clone)]
pub struct AuthManager {
    pub config: AuthConfig,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl AuthManager {
    pub fn new(config: AuthConfig) -> Self {
        Self {
            config,
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.config.is_enabled()
    }

    pub fn current_agent_bearer(&self, headers: &HeaderMap) -> Option<Agent> {
        let raw = headers.get(AUTHORIZATION)?.to_str().ok()?;
        let token = raw
            .strip_prefix("Bearer ")
            .or_else(|| raw.strip_prefix("bearer "))?
            .trim();
        if token.is_empty() {
            return None;
        }
        self.config.verify_agent_token(token)
    }

    pub fn current_user(&self, headers: &HeaderMap) -> Option<String> {
        let token = extract_cookie(headers, SESSION_COOKIE)?;
        let now = now_secs();
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        match map.get(&token) {
            Some(s) if s.expires_at > now => Some(s.user.clone()),
            Some(_) => {
                map.remove(&token);
                None
            }
            None => None,
        }
    }

    pub fn create_session(&self, user: impl Into<String>) -> String {
        let token = random_hex(32);
        let session = Session {
            user: user.into(),
            expires_at: now_secs() + SESSION_TTL_SECS,
        };
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        map.insert(token.clone(), session);
        token
    }

    pub fn revoke_from_headers(&self, headers: &HeaderMap) {
        if let Some(token) = extract_cookie(headers, SESSION_COOKIE) {
            let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
            map.remove(&token);
        }
    }

    pub fn session_cookie_header(&self, token: &str) -> String {
        format!(
            "{SESSION_COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_TTL_SECS}"
        )
    }

    pub fn clear_session_cookie_header(&self) -> String {
        format!("{SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
    }

    pub fn oauth_state_cookie_header(&self, state: &str) -> String {
        format!("{OAUTH_STATE_COOKIE}={state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600")
    }

    pub fn clear_oauth_state_cookie_header(&self) -> String {
        format!("{OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
    }

    pub fn verify_oauth_state(&self, headers: &HeaderMap, state: &str) -> bool {
        let Some(cookie_state) = extract_cookie(headers, OAUTH_STATE_COOKIE) else {
            return false;
        };
        !state.is_empty() && constant_time_eq(cookie_state.as_bytes(), state.as_bytes())
    }

    /// GitHub OAuth code를 access_token으로 교환하고 사용자 login을 조회한 뒤 allowlist를 검증한다.
    pub fn exchange_github_code(&self, code: &str) -> Result<String, String> {
        let Some(cfg) = &self.config.github_oauth else {
            return Err("GitHub OAuth가 설정되지 않았습니다".into());
        };
        if cfg.allowed_users.is_empty() {
            return Err(
                "허용된 GitHub 계정(--allowed-users / MADANG_ALLOWED_USERS)이 설정되지 않았습니다"
                    .into(),
            );
        }
        let resp = ureq::post("https://github.com/login/oauth/access_token")
            .set("Accept", "application/json")
            .set("User-Agent", "moru-madang")
            .send_json(serde_json::json!({
                "client_id": cfg.client_id,
                "client_secret": cfg.client_secret,
                "code": code,
            }))
            .map_err(|e| format!("GitHub OAuth 토큰 교환 실패: {e}"))?;

        let tok_json: serde_json::Value = resp
            .into_json()
            .map_err(|e| format!("GitHub OAuth 응답 파싱 실패: {e}"))?;
        let access_token = tok_json
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "GitHub OAuth access_token을 받지 못했습니다".to_string())?;

        let user_resp = ureq::get("https://api.github.com/user")
            .set("Authorization", &format!("Bearer {access_token}"))
            .set("Accept", "application/vnd.github+json")
            .set("User-Agent", "moru-madang")
            .call()
            .map_err(|e| format!("GitHub 사용자 조회 실패: {e}"))?;
        let user_json: serde_json::Value = user_resp
            .into_json()
            .map_err(|e| format!("GitHub 사용자 응답 파싱 실패: {e}"))?;
        let login = user_json
            .get("login")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "GitHub 사용자 login을 읽지 못했습니다".to_string())?
            .to_ascii_lowercase();

        if !cfg.allowed_users.iter().any(|u| u == &login) {
            return Err(format!("허용되지 않은 GitHub 계정입니다: {login}"));
        }
        Ok(login)
    }

    pub fn github_authorize_url(&self, state: &str) -> Option<String> {
        let cfg = self.config.github_oauth.as_ref()?;
        let mut url = format!(
            "https://github.com/login/oauth/authorize?client_id={}&scope=read:user&state={state}",
            cfg.client_id
        );
        if let Some(base) = cfg.public_url.as_deref() {
            let cb = format!("{}/auth/github/callback", base.trim_end_matches('/'));
            url.push_str(&format!("&redirect_uri={}", percent_encode(&cb)));
        }
        Some(url)
    }
}

pub fn set_cookie_header_name() -> axum::http::HeaderName {
    SET_COOKIE
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let (k, v) = part.trim().split_once('=')?;
        if k.trim() == name {
            return Some(v.trim().to_string());
        }
    }
    None
}

pub fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let _ = f.read_exact(&mut buf);
        }
    }
    if buf.iter().all(|&b| b == 0) {
        // 비유닉스 폴백: 나노초 + PID 혼합
        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(1)
            ^ (std::process::id() as u128);
        let mut x = seed as u64;
        for b in &mut buf {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            *b = (x >> 32) as u8;
        }
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn login_page_html(auth: &AuthConfig, error_msg: Option<&str>) -> String {
    let has_github = auth.github_oauth.is_some();
    let has_passcode = auth.passcode.is_some();
    let err_html = match error_msg {
        Some(m) => format!(
            r#"<div class="login-err">{}</div>"#,
            m.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
        ),
        None => String::new(),
    };
    let github_btn = if has_github {
        r#"<a class="login-gh-btn" href="/auth/github">GitHub 계정으로 로그인</a>"#
    } else {
        ""
    };
    let divider = if has_github && has_passcode {
        r#"<div class="login-sep"><span>또는</span></div>"#
    } else {
        ""
    };
    let pass_form = if has_passcode {
        r#"<form id="pass-form" class="login-form">
          <input type="password" id="pass-input" name="passcode" placeholder="패스코드 입력" autocomplete="current-password" required autofocus>
          <button type="submit">마당 열기</button>
        </form>
        <script>
          document.getElementById("pass-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const passcode = document.getElementById("pass-input").value;
            const res = await fetch("/auth/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ passcode }),
            });
            if (res.ok) { location.href = "/"; return; }
            const data = await res.json().catch(() => ({}));
            const box = document.getElementById("pass-err");
            box.textContent = data.error || "패스코드가 올바르지 않습니다";
            box.hidden = false;
          });
        </script>"#
    } else {
        ""
    };

    format!(
        r#"<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>모루 마당 · 로그인</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #fafafb; color: #0a0a0b;
    font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", sans-serif;
  }}
  .card {{
    width: min(380px, calc(100vw - 32px));
    background: #ffffff; border: 1px solid #e4e4e7; border-radius: 14px;
    padding: 32px 28px; text-align: center;
    box-shadow: 0 10px 30px rgba(10,10,11,0.06);
  }}
  .mo {{ width: 76px; height: 76px; object-fit: contain; margin-bottom: 10px; }}
  h1 {{ margin: 0 0 6px; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }}
  p {{ margin: 0 0 22px; font-size: 13px; color: #71717a; }}
  .login-gh-btn {{
    display: flex; align-items: center; justify-content: center;
    width: 100%; height: 40px; border-radius: 8px;
    background: #0a0a0b; color: #ffffff; text-decoration: none;
    font-size: 13.5px; font-weight: 600;
  }}
  .login-gh-btn:hover {{ opacity: 0.88; }}
  .login-sep {{
    margin: 16px 0; display: flex; align-items: center; gap: 10px;
    font-size: 11.5px; color: #a1a1aa;
  }}
  .login-sep::before, .login-sep::after {{
    content: ""; flex: 1; height: 1px; background: #e4e4e7;
  }}
  .login-form {{ display: flex; flex-direction: column; gap: 10px; }}
  .login-form input {{
    height: 40px; padding: 0 12px; border: 1px solid #d4d4d8; border-radius: 8px;
    font-size: 14px; outline: none;
  }}
  @media (max-width: 768px), (hover: none) and (pointer: coarse) {{
    .login-form input {{ font-size: 16px; }}
  }}
  .login-form input:focus {{ border-color: #0a0a0b; }}
  .login-form button {{
    height: 40px; border: none; border-radius: 8px; background: #0a0a0b; color: #fff;
    font-size: 13.5px; font-weight: 600; cursor: pointer;
  }}
  .login-form button:hover {{ opacity: 0.88; }}
  .login-err {{
    margin-bottom: 14px; padding: 9px 12px; border-radius: 8px;
    background: #fef2f2; color: #dc2626; font-size: 12.5px;
  }}
</style>
</head>
<body>
  <main class="card">
    <img class="mo" src="/assets/mo.png" alt="모루">
    <h1>모루 마당</h1>
    <p>허용된 사용자만 입장할 수 있는 프라이빗 마당입니다.</p>
    {err_html}
    <div id="pass-err" class="login-err" hidden></div>
    {github_btn}
    {divider}
    {pass_form}
  </main>
</body>
</html>"#
    )
}
