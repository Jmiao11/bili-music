use super::{api_data, client::response_data, AccountService, ApiError, AppState, Session};
use crate::library::linked::fetch::{folders, AccountFavoriteFolder};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn notice(error: ApiError) -> String {
    match error {
        ApiError::Rejected(_) | ApiError::NotSent => return error.message(),
        ApiError::Login => "请先登录 B 站",
        ApiError::Restricted => "请求受限，请前往 B 站完成验证后再试",
        ApiError::Denied | ApiError::Private => "B 站未允许此操作",
        _ => "暂时无法获取 B 站互动信息",
    }
    .into()
}

fn id(raw: &str) -> Result<u64, ApiError> {
    raw.parse::<NonZeroU64>()
        .map(NonZeroU64::get)
        .map_err(|_| ApiError::Invalid)
}

fn number(v: &Value) -> Result<u64, ApiError> {
    v.as_u64().ok_or(ApiError::Invalid)
}

fn text(v: &Value) -> Result<String, ApiError> {
    v.as_str().map(str::to_owned).ok_or(ApiError::Invalid)
}

fn image(v: &Value) -> Option<String> {
    let mut url = reqwest::Url::parse(v.as_str()?).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.domain()?.ends_with(".hdslb.com")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url.into())
}

impl AccountService {
    pub(crate) async fn viewer(
        &self,
        generation: u64,
        logged_in: bool,
    ) -> Result<Option<Session>, ApiError> {
        self.ensure_loaded().await;
        let guard = self.state.read().await;
        let session = self.identity(&guard);
        if self.generation() != generation || logged_in != session.is_some() {
            return Err(ApiError::Login);
        }
        Ok(session)
    }

    pub(super) async fn public_data(&self, path: &str) -> Result<Value, ApiError> {
        api_data(
            self.client
                .http
                .get(format!("{}{path}", self.client.api_base))
                .header(USER_AGENT, DESKTOP_USER_AGENT)
                .header(REFERER, BILIBILI_REFERER),
        )
        .await
    }

    async fn video(&self, bvid: &str) -> Result<Video, ApiError> {
        let bv = crate::library::normalize_bvid(bvid).map_err(|_| ApiError::Invalid)?;
        let data = self
            .public_data(&format!("/x/web-interface/view?bvid={bv}"))
            .await?;
        if data["bvid"] != bv {
            return Err(ApiError::Invalid);
        }
        let owner = &data["owner"];
        // 计数缺失或异常时留空，不能当成 0，也不能影响互动。
        let count = |key: &str| data["stat"][key].as_u64();
        Ok(Video {
            aid: number(&data["aid"])?.to_string(),
            uid: number(&owner["mid"])?.to_string(),
            name: text(&owner["name"])?,
            avatar: image(&owner["face"]),
            limit: match number(&data["copyright"])? {
                1 => 2,
                2 => 1,
                _ => 0,
            },
            plays: count("view"),
            likes: count("like"),
            coins: count("coin"),
            favorites: count("favorite"),
            replies: count("reply"),
            published: data["pubdate"].as_u64().filter(|&time| time > 0),
        })
    }
}

#[derive(Serialize)]
#[cfg_attr(test, derive(Default))]
pub(crate) struct Video {
    aid: String,
    uid: String,
    name: String,
    avatar: Option<String>,
    limit: u8,
    plays: Option<u64>,
    likes: Option<u64>,
    coins: Option<u64>,
    favorites: Option<u64>,
    replies: Option<u64>,
    published: Option<u64>,
}

#[tauri::command]
pub(crate) async fn interaction_video(
    state: tauri::State<'_, AppState>,
    bvid: String,
) -> Result<Video, String> {
    state.account.video(&bvid).await.map_err(notice)
}

#[derive(Serialize)]
pub(crate) struct Status {
    liked: bool,
    coins: u64,
    saved: bool,
    following: bool,
}

fn flag(v: &Value) -> Result<bool, ApiError> {
    match v.as_bool() {
        Some(b) => Ok(b),
        None => Ok(number(v)? != 0),
    }
}

pub(super) type CoinReceipts = Arc<Mutex<BTreeMap<u64, CoinReceipt>>>;

#[derive(Default)]
pub(super) struct CoinReceipt {
    confirmed: u64,
    pending: Option<PendingCoin>,
}

#[derive(Clone, Copy, PartialEq)]
struct PendingCoin {
    total: u64,
    // 在途时不允许用读请求释放占位。结果不明后，先等关系接口追上。
    verify_after: Option<Instant>,
}

// 只持有这次登录的回执表，不跨网络持锁。其他接口刷新个人缓存不影响结算。
struct CoinPost {
    receipts: CoinReceipts,
    aid: u64,
    outcome: Option<Result<(), ApiError>>,
}

impl Drop for CoinPost {
    fn drop(&mut self) {
        let mut receipts = self.receipts.lock().unwrap();
        let receipt = receipts.get_mut(&self.aid).unwrap();
        let pending = receipt.pending.take().unwrap();
        match self.outcome {
            Some(Ok(())) => receipt.confirmed = receipt.confirmed.max(pending.total),
            None | Some(Err(ApiError::Failed | ApiError::Invalid))
                if receipt.confirmed < pending.total =>
            {
                receipt.pending = Some(PendingCoin {
                    verify_after: Some(Instant::now() + Duration::from_secs(15)),
                    ..pending
                });
            }
            _ => {}
        }
    }
}

async fn status(
    account: &AccountService,
    session: Session,
    aid: u64,
    verify: bool,
) -> Result<Status, ApiError> {
    let started = Instant::now();
    let data = account
        .data(
            session,
            &format!("/x/web-interface/archive/relation?aid={aid}"),
        )
        .await?;
    let mut status = Status {
        liked: flag(&data["like"])?,
        coins: number(&data["coin"])?,
        saved: flag(&data["favorite"])?,
        following: flag(&data["attention"])?,
    };
    let receipts = account.authenticated(session).await?._guard.coins.clone();
    let check = {
        let mut all = receipts.lock().unwrap();
        let Some(receipt) = all.get_mut(&aid) else {
            return Ok(status);
        };
        let observed = status.coins;
        receipt.confirmed = receipt.confirmed.max(observed);
        status.coins = receipt.confirmed;
        let Some(pending) = receipt.pending else {
            return Ok(status);
        };
        let Some(after) = pending.verify_after else {
            return Ok(status);
        };
        if observed >= pending.total {
            receipt.pending = None;
            return Ok(status);
        }
        if !verify || started < after || observed != receipt.confirmed {
            return Ok(status);
        }
        pending
    };
    // 只有刷新互动状态才能核实未扣款。提交前的旧计数不能自行放行重发。
    let data = account
        .data(
            session,
            &format!("/x/web-interface/archive/coins?aid={aid}"),
        )
        .await?;
    let paid = number(&data["multiply"])?;
    let mut all = receipts.lock().unwrap();
    let receipt = all.get_mut(&aid).unwrap();
    if receipt.pending == Some(check)
        && (paid >= check.total || paid == status.coins && paid == receipt.confirmed)
    {
        receipt.pending = None;
    }
    // 迟到的明细不能解除下一笔占位，但已扣的枚数始终有效。
    receipt.confirmed = receipt.confirmed.max(paid);
    status.coins = receipt.confirmed;
    Ok(status)
}

async fn login(account: &AccountService, generation: u64) -> Result<Session, String> {
    account
        .viewer(generation, true)
        .await
        .map_err(notice)?
        .ok_or_else(|| notice(ApiError::Login))
}

#[tauri::command]
pub(crate) async fn interaction_status(
    state: tauri::State<'_, AppState>,
    generation: u64,
    aid: String,
) -> Result<Status, String> {
    let account = &state.account;
    status(
        account,
        login(account, generation).await?,
        id(&aid).map_err(notice)?,
        true,
    )
    .await
    .map_err(notice)
}

#[tauri::command]
pub(crate) async fn interaction_folders(
    state: tauri::State<'_, AppState>,
    generation: u64,
    aid: String,
) -> Result<Vec<AccountFavoriteFolder>, String> {
    let account = &state.account;
    folders(
        account,
        login(account, generation).await?,
        true,
        Some(id(&aid).map_err(notice)?),
    )
    .await
    .map_err(notice)
}

#[tauri::command]
pub(crate) async fn interaction_balance(
    state: tauri::State<'_, AppState>,
    generation: u64,
) -> Result<f64, String> {
    let account = &state.account;
    let data = account
        .data(login(account, generation).await?, "/x/web-interface/nav")
        .await
        .map_err(notice)?;
    data["money"]
        .as_f64()
        .ok_or_else(|| notice(ApiError::Invalid))
}

#[derive(Serialize)]
pub(crate) struct EmotePackage {
    name: String,
    items: Vec<Emote>,
}

#[derive(Serialize)]
struct Emote {
    text: String,
    url: Option<String>,
}

fn emote_package(pack: &Value) -> Option<EmotePackage> {
    let standard = matches!(pack["id"].as_u64(), Some(1 | 2));
    let available =
        |v: &Value| standard || (v["flags"]["unlocked"] != 0 && v["flags"]["unlocked"] != false);
    if !available(pack) {
        return None;
    }
    let items: Vec<_> = rows(&pack["emote"])
        .filter(|v| available(v))
        .filter_map(|v| {
            let text = v["text"].as_str()?.trim();
            if text.is_empty() {
                return None;
            }
            let url = match v["url"].as_str() {
                Some(s) if s.starts_with("//") => image(&Value::String(format!("https:{s}"))),
                _ => image(&v["url"]),
            };
            Some(Emote {
                text: text.into(),
                url,
            })
        })
        .collect();
    (!items.is_empty()).then(|| EmotePackage {
        name: pack["text"].as_str().unwrap_or("表情").into(),
        items,
    })
}

async fn read_emotes(
    account: &AccountService,
    generation: u64,
    logged_in: bool,
) -> Result<Vec<EmotePackage>, ApiError> {
    let session = account.viewer(generation, logged_in).await?;
    let data = match session {
        Some(s) => {
            account
                .data(s, "/x/emote/user/panel/web?business=reply")
                .await?
        }
        None => {
            account
                .public_data("/x/emote/package?business=reply&ids=1,2")
                .await?
        }
    };
    if account.viewer(generation, logged_in).await? != session {
        return Err(ApiError::Login);
    }
    let packs = data["packages"].as_array().ok_or(ApiError::Invalid)?;
    Ok(packs.iter().filter_map(emote_package).collect())
}

#[tauri::command]
pub(crate) async fn interaction_emotes(
    state: tauri::State<'_, AppState>,
    generation: u64,
    logged_in: bool,
) -> Result<Vec<EmotePackage>, String> {
    read_emotes(&state.account, generation, logged_in)
        .await
        .map_err(notice)
}

#[derive(Serialize)]
pub(crate) struct Comment {
    id: String,
    parent: Option<String>,
    dialog: Option<String>,
    uid: String,
    name: String,
    avatar: Option<String>,
    message: String,
    emotes: BTreeMap<String, String>,
    pictures: Vec<String>,
    likes: u64,
    replies: u64,
    liked: bool,
    mine: bool,
    pinned: bool,
    featured: bool,
    time: u64,
}

#[derive(Serialize)]
pub(crate) struct Comments {
    items: Vec<Comment>,
    total: u64,
    more: bool,
}

fn rows(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn comment(v: &Value, uid: Option<u64>, pinned: bool) -> Result<Comment, ApiError> {
    let author = number(&v["mid"])?;
    let content = &v["content"];
    Ok(Comment {
        id: number(&v["rpid"])?.to_string(),
        parent: v["parent"]
            .as_u64()
            .and_then(NonZeroU64::new)
            .map(|n| n.to_string()),
        dialog: v["dialog"]
            .as_u64()
            .and_then(NonZeroU64::new)
            .map(|n| n.to_string()),
        uid: author.to_string(),
        name: text(&v["member"]["uname"])?,
        avatar: image(&v["member"]["avatar"]),
        message: text(&content["message"])?,
        emotes: content["emote"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, e)| Some((name.clone(), image(&e["url"])?)))
            .collect(),
        pictures: rows(&content["pictures"])
            .filter_map(|p| image(&p["img_src"]))
            .collect(),
        likes: number(&v["like"])?,
        replies: number(&v["rcount"])?,
        liked: uid.is_some() && v["action"] == 1,
        mine: uid == Some(author),
        pinned,
        featured: v["is_selected"] == true
            || v["reply_control"]["is_selected"] == true
            || rows(&v["card_label"]).any(|label| label["text_content"] == "精选"),
        time: number(&v["ctime"])?,
    })
}

fn comments(data: &Value, uid: Option<u64>, first: bool) -> Result<Comments, ApiError> {
    let page = &data["page"];
    let count = number(&page["count"])?;
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    if first {
        for v in [
            &data["upper"]["top"],
            &data["top"]["upper"],
            &data["top"]["admin"],
            &data["top"]["vote"],
        ]
        .into_iter()
        .chain(rows(&data["top_replies"]))
        {
            if !v.is_null() && seen.insert(number(&v["rpid"])?) {
                items.push(comment(v, uid, true)?);
            }
        }
    }
    if !data["replies"].is_array() && !(data["replies"].is_null() && count == 0) {
        return Err(ApiError::Invalid);
    }
    for v in rows(&data["replies"]) {
        if seen.insert(number(&v["rpid"])?) {
            items.push(comment(v, uid, false)?);
        }
    }
    Ok(Comments {
        items,
        total: page["acount"].as_u64().unwrap_or(count),
        more: number(&page["num"])?.saturating_mul(number(&page["size"])?) < count,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Query {
    generation: u64,
    logged_in: bool,
    aid: String,
    page: u32,
    latest: bool,
    root: Option<String>,
}

async fn read_comments(account: &AccountService, query: Query) -> Result<Comments, ApiError> {
    let session = account.viewer(query.generation, query.logged_in).await?;
    let aid = id(&query.aid)?;
    let page = query.page;
    if page == 0 {
        return Err(ApiError::Invalid);
    }
    let target = format!("type=1&oid={aid}&pn={page}&ps=20");
    let path = match &query.root {
        Some(root) => format!("/x/v2/reply/reply?{target}&root={}", id(root)?),
        None => format!("/x/v2/reply?{target}&sort={}", u8::from(!query.latest)),
    };
    let data = match session {
        Some(s) => account.data(s, &path).await?,
        None => account.public_data(&path).await?,
    };
    if account.viewer(query.generation, query.logged_in).await? != session {
        return Err(ApiError::Login);
    }
    comments(
        &data,
        session.map(|s| s.uid),
        page == 1 && query.root.is_none(),
    )
}

#[tauri::command]
pub(crate) async fn interaction_comments(
    state: tauri::State<'_, AppState>,
    query: Query,
) -> Result<Comments, String> {
    read_comments(&state.account, query).await.map_err(notice)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Write {
    Like {
        active: bool,
    },
    Follow {
        uid: String,
        active: bool,
    },
    Coin {
        amount: u8,
        liked: bool,
        previous: u64,
    },
    Save {
        add: Vec<String>,
        remove: Vec<String>,
    },
    Send {
        message: String,
        root: Option<String>,
        parent: Option<String>,
    },
    CommentLike {
        rpid: String,
        active: bool,
    },
    Delete {
        rpid: String,
    },
}

async fn prepare(
    account: &AccountService,
    session: Session,
    video: &Video,
    action: Write,
) -> Result<(&'static str, Vec<(&'static str, String)>), ApiError> {
    let aid = id(&video.aid)?;
    let mut fields = Vec::new();
    if matches!(
        action,
        Write::Send { .. } | Write::CommentLike { .. } | Write::Delete { .. }
    ) {
        fields.extend([("type", "1".into()), ("oid", aid.to_string())]);
    }
    let path = match action {
        Write::Like { active } => {
            fields.extend([
                ("aid", aid.to_string()),
                ("like", if active { "1" } else { "2" }.into()),
            ]);
            "/x/web-interface/archive/like"
        }
        Write::Follow { uid, active } => {
            if uid != video.uid || id(&uid)? == session.uid {
                return Err(ApiError::Denied);
            }
            fields.extend([
                ("fid", uid),
                ("act", if active { "1" } else { "2" }.into()),
                ("re_src", "11".into()),
            ]);
            "/x/relation/modify"
        }
        Write::Coin {
            amount,
            liked,
            previous,
        } => {
            if !(1..=2).contains(&amount)
                || id(&video.uid)? == session.uid
                || previous.saturating_add(amount.into()) > u64::from(video.limit)
                || status(account, session, aid, false).await?.coins != previous
            {
                return Err(ApiError::Denied);
            }
            fields.extend([
                ("aid", aid.to_string()),
                ("multiply", amount.to_string()),
                ("select_like", u8::from(liked).to_string()),
            ]);
            "/x/web-interface/coin/add"
        }
        Write::Save { add, remove } => {
            if add.is_empty() && remove.is_empty() {
                return Err(ApiError::Invalid);
            }
            fields.extend([("type", "2".into()), ("rid", aid.to_string())]);
            let mut seen = HashSet::new();
            for (key, ids) in [("add_media_ids", add), ("del_media_ids", remove)] {
                for raw in &ids {
                    if !seen.insert(id(raw)?) {
                        return Err(ApiError::Invalid);
                    }
                }
                if !ids.is_empty() {
                    fields.push((key, ids.join(",")));
                }
            }
            "/x/v3/fav/resource/deal"
        }
        Write::Send {
            message,
            root,
            parent,
        } => {
            if message.trim().is_empty() || root.is_some() != parent.is_some() {
                return Err(ApiError::Invalid);
            }
            fields.extend([("message", message), ("plat", "1".into())]);
            if let (Some(root), Some(parent)) = (root, parent) {
                fields.extend([
                    ("root", id(&root)?.to_string()),
                    ("parent", id(&parent)?.to_string()),
                ]);
            }
            "/x/v2/reply/add"
        }
        Write::CommentLike { rpid, active } => {
            fields.extend([
                ("rpid", id(&rpid)?.to_string()),
                ("action", u8::from(active).to_string()),
            ]);
            "/x/v2/reply/action"
        }
        Write::Delete { rpid } => {
            let rpid = id(&rpid)?;
            let info = account
                .data(
                    session,
                    &format!("/x/v2/reply/info?type=1&oid={aid}&rpid={rpid}"),
                )
                .await?;
            if info["mid"] != session.uid || info["oid"] != aid || info["rpid"] != rpid {
                return Err(ApiError::Denied);
            }
            fields.push(("rpid", rpid.to_string()));
            "/x/v2/reply/del"
        }
    };
    Ok((path, fields))
}

async fn submit(
    account: &AccountService,
    generation: u64,
    bvid: String,
    aid: String,
    action: Write,
) -> Result<Option<bool>, String> {
    let session = login(account, generation).await?;
    let video = account.video(&bvid).await.map_err(notice)?;
    if video.aid != aid {
        return Err(notice(ApiError::Invalid));
    }
    let payment = match action {
        Write::Coin {
            previous, amount, ..
        } => Some((previous, amount)),
        _ => None,
    };
    let coin = matches!(action, Write::Coin { .. });
    let (path, fields) = prepare(account, session, &video, action)
        .await
        .map_err(|err| {
            if coin && err == ApiError::Denied {
                "投币条件已变化，未提交，请刷新状态".to_owned()
            } else {
                notice(err)
            }
        })?;
    let request = {
        let guard = account.authenticated(session).await.map_err(notice)?;
        let creds = guard._guard.credentials.as_ref().unwrap();
        if creds.bili_jct.is_empty() {
            return Err("请重新登录 B 站".into());
        }
        let url = reqwest::Url::parse(&format!("{}{path}", account.client.api_base)).unwrap();
        let mut form = url.clone();
        form.query_pairs_mut()
            .extend_pairs(fields)
            .append_pair("csrf", &creds.bili_jct);
        account
            .client
            .http
            .post(url)
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, creds.cookie_header())
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form.query().unwrap().to_owned())
    };
    let post = if let Some((previous, amount)) = payment {
        let guard = account.authenticated(session).await.map_err(notice)?;
        let mut receipts = guard._guard.coins.lock().unwrap();
        let aid = id(&aid).map_err(notice)?;
        let receipt = receipts.entry(aid).or_default();
        if receipt.pending.is_some() {
            return Err("上次投币尚未核实，请稍后重新打开投币窗口核对".into());
        }
        if receipt.confirmed > previous {
            return Err("投币条件已变化，未提交，请刷新状态".into());
        }
        receipt.confirmed = previous;
        receipt.pending = Some(PendingCoin {
            total: previous + u64::from(amount),
            verify_after: None,
        });
        Some(CoinPost {
            receipts: guard._guard.coins.clone(),
            aid,
            outcome: None,
        })
    } else {
        None
    };
    let result = response_data(request, true).await;
    if let Some(mut post) = post {
        post.outcome = Some(result.as_ref().map(|_| ()).map_err(|e| *e));
    }
    let _guard = account.authenticated(session).await.map_err(notice)?;
    match result {
        Ok(data) if coin => Ok(data["like"].as_bool()),
        Ok(_) => Ok(None),
        Err(ApiError::Invalid | ApiError::Failed) => Err("操作结果不明，请核对后再操作".into()),
        Err(e) => Err(notice(e)),
    }
}

#[tauri::command]
pub(crate) async fn interaction_write(
    state: tauri::State<'_, AppState>,
    generation: u64,
    bvid: String,
    aid: String,
    action: Write,
) -> Result<Option<bool>, String> {
    submit(&state.account, generation, bvid, aid, action).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::{HeaderMap, Method, Uri},
        routing::any,
        Json, Router,
    };
    use serde_json::json;
    use tokio::sync::{mpsc, oneshot};

    type Requests = mpsc::UnboundedReceiver<(Uri, Method, bool, String, oneshot::Sender<Value>)>;

    async fn setup() -> (AccountService, Requests) {
        let (tx, rx) = mpsc::unbounded_channel();
        let app = Router::new().fallback(any(
            move |uri: Uri, method: Method, headers: HeaderMap, body: String| {
                let tx = tx.clone();
                async move {
                    let (respond, reply) = oneshot::channel();
                    tx.send((uri, method, headers.contains_key("cookie"), body, respond))
                        .unwrap();
                    Json(reply.await.unwrap())
                }
            },
        ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let service = AccountService::test(&format!("http://{}", listener.local_addr().unwrap()));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (service, rx)
    }

    fn response() -> Value {
        let row = json!({"rpid":9007199254740993u64, "mid":42, "like":1, "rcount":3, "ctime":1,
            "action":1, "member":{"uname":"听众","avatar":"https://example.invalid/remote"},
            "content":{"message":"<img> [微笑]","emote":{"[微笑]":{"url":"http://i0.hdslb.com/face.png"}},"pictures":[{"img_src":"file:///unsafe"}]}});
        json!({"code":0,"data":{"page":{"num":1,"size":20,"count":22,"acount":41},
            "upper":{"top":row.clone()},"replies":[row]}})
    }

    fn query(generation: u64) -> Query {
        Query {
            generation,
            logged_in: generation != 0,
            aid: "123".into(),
            page: 1,
            latest: false,
            root: None,
        }
    }

    #[test]
    fn interaction_input_and_status_contract() {
        let input: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/contract/input-interaction.json"
        ))
        .unwrap();
        let q: Query = serde_json::from_value(input["query"].clone()).unwrap();
        assert_eq!(q.root.as_deref(), Some("9007199254740993"));
        let write: Write = serde_json::from_value(input["action"].clone()).unwrap();
        assert!(matches!(write, Write::CommentLike { active: true, .. }));
        crate::contract_tests::assert_fixture(
            "interaction-status",
            &Status {
                liked: false,
                coins: 1,
                saved: true,
                following: true,
            },
        );
        crate::contract_tests::assert_fixture(
            "interaction-video-avatar",
            &Video {
                aid: "124".into(),
                uid: "99".into(),
                name: "UP".into(),
                limit: 1,
                avatar: Some("https://i0.hdslb.com/synthetic.png".into()),
                plays: Some(1_286_000),
                likes: Some(52_000),
                coins: Some(8_042),
                favorites: Some(12_345),
                replies: Some(328),
                published: Some(1_780_000_000),
            },
        );
    }

    #[tokio::test]
    async fn video_counts_are_optional_and_never_guessed() {
        let (service, mut rx) = setup().await;
        for (extra, plays, likes, published) in [
            (
                json!({"stat":{"view":1_286_000,"like":0},"pubdate":1_780_000_000}),
                Some(1_286_000),
                Some(0),
                Some(1_780_000_000),
            ),
            (
                json!({"stat":{"view":"--","like":-1},"pubdate":0}),
                None,
                None,
                None,
            ),
            (json!({}), None, None, None),
        ] {
            let mut data = json!({"bvid":"BV0000000001","aid":123,"copyright":1,"owner":{"name":"作者","mid":98}});
            data.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let (video, ()) = tokio::join!(service.video("BV0000000001"), async {
                let (uri, _, cookie, _, answer) = rx.recv().await.unwrap();
                assert_eq!(uri, "/x/web-interface/view?bvid=BV0000000001");
                assert!(!cookie);
                answer.send(json!({"code":0,"data":data})).unwrap();
            });
            let video = video.unwrap();
            assert_eq!(
                (video.plays, video.likes, video.published),
                (plays, likes, published)
            );
            assert_eq!(video.coins, None);
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn emotes_use_guest_defaults_and_filter_locked_packs() {
        let (service, mut rx) = setup().await;
        for logged_in in [false, true] {
            let generation = if logged_in {
                service.set_test_authenticated(42).await
            } else {
                0
            };
            let (result, ()) = tokio::join!(read_emotes(&service, generation, logged_in), async {
                let (uri, _, cookie, _, answer) = rx.recv().await.unwrap();
                assert_eq!(cookie, logged_in);
                let path = if logged_in {
                    "/x/emote/user/panel/web?business=reply"
                } else {
                    "/x/emote/package?business=reply&ids=1,2"
                };
                assert_eq!(uri, path);
                answer.send(json!({"code":0,"data":{"packages":[
                    {"id":1,"text":"默认","emote":[{"text":"[微笑]","url":"//i0.hdslb.com/test.png"},{"text":"^^","url":"https://example.invalid/a"}]},
                    {"id":3,"flags":{"unlocked":0},"emote":[{"text":"[未解锁]"}]}
                ]}})).unwrap();
            });
            let packs = result.unwrap();
            assert_eq!(packs.len(), 1);
            assert_eq!(
                packs[0].items[0].url.as_deref(),
                Some("https://i0.hdslb.com/test.png")
            );
            assert!(packs[0].items[1].url.is_none());
        }
    }

    #[tokio::test]
    async fn comments_contract_and_account_boundary() {
        let (service, mut rx) = setup().await;
        let (guest, ()) = tokio::join!(read_comments(&service, query(0)), async {
            let (uri, method, cookie, _, answer) = rx.recv().await.unwrap();
            assert_eq!(method, Method::GET);
            assert_eq!(uri, "/x/v2/reply?type=1&oid=123&pn=1&ps=20&sort=1");
            assert!(!cookie);
            answer.send(response()).unwrap();
        });
        let guest = guest.unwrap();
        assert!(guest.more && guest.items.len() == 1 && guest.items[0].pinned);
        assert!(!guest.items[0].mine && !guest.items[0].liked);
        assert_eq!(guest.items[0].id, "9007199254740993");
        assert!(guest.items[0].avatar.is_none() && guest.items[0].pictures.is_empty());
        let generation = service.set_test_authenticated(42).await;
        let (logged, ()) = tokio::join!(read_comments(&service, query(generation)), async {
            let (_, _, cookie, _, answer) = rx.recv().await.unwrap();
            assert!(cookie);
            answer.send(response()).unwrap();
        });
        let logged = logged.unwrap();
        assert!(logged.items[0].mine && logged.items[0].liked);
        crate::contract_tests::assert_fixture("interaction-comments", &logged);
        let mut child = query(generation);
        child.root = Some("9007199254740993".into());
        let (late, ()) = tokio::join!(read_comments(&service, child), async {
            let (uri, _, _, _, answer) = rx.recv().await.unwrap();
            assert_eq!(
                uri,
                "/x/v2/reply/reply?type=1&oid=123&pn=1&ps=20&root=9007199254740993"
            );
            service.set_test_authenticated(43).await;
            answer.send(response()).unwrap();
        });
        assert!(matches!(late, Err(ApiError::Login)));
    }

    #[tokio::test]
    async fn writes_use_one_form_and_stop_on_challenge_or_uncertain_response() {
        let (service, mut rx) = setup().await;
        let generation = service.set_test_authenticated(42).await;
        service
            .state
            .write()
            .await
            .credentials
            .as_mut()
            .unwrap()
            .bili_jct = "synthetic".into();
        for (response, expected) in [
            (json!({"code":0}), Ok(None)),
            (
                json!({"code":12051}),
                Err("B 站提示评论重复，请先核对评论区".into()),
            ),
            (
                json!({"code":0,"data":{"need_captcha":true}}),
                Err(notice(ApiError::Restricted)),
            ),
            (json!({"code":12015}), Err(notice(ApiError::Restricted))),
            (
                json!({"code":-504}),
                Err("操作结果不明，请核对后再操作".into()),
            ),
            (json!({}), Err("操作结果不明，请核对后再操作".into())),
        ] {
            let action = Write::Send {
                message: "A&B".into(),
                root: Some("9007199254740993".into()),
                parent: Some("9007199254740994".into()),
            };
            let (result, ()) = tokio::join!(
                submit(
                    &service,
                    generation,
                    "BV0000000001".into(),
                    "123".into(),
                    action
                ),
                async {
                    let (uri, _, cookie, _, answer) = rx.recv().await.unwrap();
                    assert_eq!(uri, "/x/web-interface/view?bvid=BV0000000001");
                    assert!(!cookie);
                    answer.send(json!({"code":0,"data":{"bvid":"BV0000000001","aid":123,"copyright":1,"owner":{"name":"作者","mid":98}}})).unwrap();
                    let (uri, method, cookie, form, answer) = rx.recv().await.unwrap();
                    assert_eq!(method, Method::POST);
                    assert_eq!(uri, "/x/v2/reply/add");
                    assert!(
                        cookie && form.contains("csrf=synthetic") && form.contains("message=A%26B")
                    );
                    assert!(form.contains("root=9007199254740993&parent=9007199254740994"));
                    answer.send(response).unwrap();
                }
            );
            assert_eq!(result, expected);
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn coin_returns_only_confirmed_like_and_sends_once() {
        for liked in [true, false] {
            let (service, mut rx) = setup().await;
            let generation = service.set_test_authenticated(42).await;
            service
                .state
                .write()
                .await
                .credentials
                .as_mut()
                .unwrap()
                .bili_jct = "synthetic".into();
            let action = Write::Coin {
                amount: 1,
                liked: true,
                previous: 1,
            };
            let (result, ()) = tokio::join!(
                submit(
                    &service,
                    generation,
                    "BV0000000001".into(),
                    "123".into(),
                    action
                ),
                async {
                    for data in [
                        json!({"bvid":"BV0000000001","aid":123,"copyright":1,"owner":{"name":"作者","mid":98}}),
                        json!({"coin":1,"like":0,"attention":0,"favorite":0}),
                    ] {
                        let (_, method, _, _, answer) = rx.recv().await.unwrap();
                        assert_eq!(method, Method::GET);
                        answer.send(json!({"code":0,"data":data})).unwrap();
                    }
                    let (uri, method, _, form, answer) = rx.recv().await.unwrap();
                    assert_eq!(method, Method::POST);
                    assert_eq!(uri, "/x/web-interface/coin/add");
                    assert!(form.contains("multiply=1&select_like=1"));
                    answer
                        .send(json!({"code":0,"data":{"like":liked}}))
                        .unwrap();
                }
            );
            assert_eq!(result, Ok(Some(liked)));
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn coin_connection_refused_is_not_an_unknown_write() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/x/web-interface/coin/add",
            listener.local_addr().unwrap()
        );
        drop(listener);
        let client = crate::http::client_builder().no_proxy().build().unwrap();
        assert_eq!(
            response_data(client.post(url), true).await.unwrap_err(),
            ApiError::NotSent
        );
    }

    #[tokio::test]
    async fn coin_requires_confirmation_before_using_a_stale_count() {
        let (service, mut rx) = setup().await;
        let generation = service.set_test_authenticated(42).await;
        service
            .state
            .write()
            .await
            .credentials
            .as_mut()
            .unwrap()
            .bili_jct = "synthetic".into();
        let mut posts = 0;
        for (aid, previous, observed, response, accepted) in [
            (125, 0, 0, 34004, false), // 提交过程中别的接口清掉个人缓存。
            (125, 0, 0, 0, true),      // 明确被拒绝没有扣款，可以重试。
            (123, 1, 0, 0, false),     // 没有成功回执，不能相信前端自己报的枚数。
            (123, 0, 0, 0, true),
            (123, 1, 0, 0, true),  // 第一次成功后，查询仍是 0。
            (123, 0, 0, 0, false), // 同一个请求重放。
            (123, 1, 1, 0, false),
            (124, 0, 0, -504, false), // 提交超时，旧值不足以放行重试。
            (124, 0, 0, 0, false),
            (124, 1, 0, 0, false),
            (124, 1, 1, 0, true), // 远端核实后，允许再投一枚。
        ] {
            let action = Write::Coin {
                amount: 1,
                liked: false,
                previous,
            };
            let result = submit(
                &service,
                generation,
                "BV0000000001".into(),
                aid.to_string(),
                action,
            );
            tokio::pin!(result);
            let reply = loop {
                tokio::select! {
                    result = &mut result => break result,
                    request = rx.recv() => {
                        let (uri, method, _, form, answer) = request.unwrap();
                        let data = match uri.path() {
                            "/x/web-interface/view" => json!({"bvid":"BV0000000001","aid":aid,"copyright":1,"owner":{"name":"作者","mid":98}}),
                            "/x/web-interface/archive/relation" => json!({"coin":observed,"like":0,"attention":0,"favorite":0}),
                            "/x/web-interface/coin/add" => {
                                assert_eq!(method, Method::POST);
                                assert!(form.contains("multiply=1"));
                                posts += 1;
                                if response == 34004 {
                                    service.drop_personal(service.session().await.unwrap()).await;
                                }
                                answer.send(json!({"code":response})).unwrap();
                                continue;
                            }
                            _ => panic!("意外请求"),
                        };
                        answer.send(json!({"code":0,"data":data})).unwrap();
                    }
                }
            };
            assert_eq!(reply.is_ok(), accepted, "{previous}, {observed}: {reply:?}");
            if response == -504 {
                // 其他业务接口拒绝登录态，但账号还未确认过期。
                service
                    .drop_personal(service.session().await.unwrap())
                    .await;
            }
        }
        assert_eq!(posts, 6);
    }

    #[tokio::test]
    async fn coin_unknown_needs_a_fresh_independent_check_before_retry() {
        let (service, mut rx) = setup().await;
        let generation = service.set_test_authenticated(42).await;
        service
            .state
            .write()
            .await
            .credentials
            .as_mut()
            .unwrap()
            .bili_jct = "synthetic".into();
        let session = service.session().await.unwrap();
        let receipts = service.state.read().await.coins.clone();
        let action = || {
            submit(
                &service,
                generation,
                "BV0000000001".into(),
                "123".into(),
                Write::Coin {
                    amount: 1,
                    liked: false,
                    previous: 0,
                },
            )
        };
        let mut posts = 0;
        let mut checks = 0;
        for step in 0..7 {
            if step == 2 {
                // 只推进本次回执的核实时间，模拟稍后手动重新打开投币窗口。
                receipts
                    .lock()
                    .unwrap()
                    .get_mut(&123)
                    .unwrap()
                    .pending
                    .as_mut()
                    .unwrap()
                    .verify_after = Some(Instant::now());
            }
            let run = async {
                if matches!(step, 1 | 2 | 4) {
                    status(&service, session, 123, true)
                        .await
                        .map(|s| Some(s.coins == 0))
                        .map_err(notice)
                } else {
                    action().await
                }
            };
            tokio::pin!(run);
            let result = loop {
                tokio::select! {
                    result = &mut run => break result,
                    request = rx.recv() => {
                        let (uri, method, _, _, answer) = request.unwrap();
                        let reply = match uri.path() {
                            "/x/web-interface/view" => json!({"code":0,"data":{"bvid":"BV0000000001","aid":123,"copyright":1,"owner":{"name":"作者","mid":98}}}),
                            "/x/web-interface/archive/relation" => json!({"code":0,"data":{"coin":0,"like":0,"attention":0,"favorite":0}}),
                            "/x/web-interface/archive/coins" => {
                                assert_eq!(method, Method::GET);
                                assert_eq!(uri.query(), Some("aid=123"));
                                assert!(matches!(step, 2 | 4));
                                checks += 1;
                                if step == 2 { json!({"code":-412}) } else { json!({"code":0,"data":{"multiply":0}}) }
                            }
                            "/x/web-interface/coin/add" => {
                                assert_eq!(method, Method::POST);
                                assert!(matches!(step, 0 | 5));
                                posts += 1;
                                if step == 0 { json!({"code":-504}) } else { json!({"code":0}) }
                            }
                            _ => panic!("意外请求"),
                        };
                        answer.send(reply).unwrap();
                    }
                }
            };
            match step {
                0 => assert!(result.unwrap_err().contains("结果不明")),
                1 | 4 => assert_eq!(result, Ok(Some(true))),
                2 => assert!(result.unwrap_err().contains("受限")),
                3 | 6 => assert!(result.is_err()),
                5 => assert_eq!(result, Ok(None)),
                _ => unreachable!(),
            }
        }
        assert_eq!((checks, posts), (2, 2));
    }

    #[tokio::test]
    async fn late_coin_detail_keeps_payment_without_clearing_a_new_post() {
        let (service, mut rx) = setup().await;
        service.set_test_authenticated(42).await;
        let session = service.session().await.unwrap();
        let receipts = service.state.read().await.coins.clone();
        let mut pending = PendingCoin {
            total: 1,
            verify_after: Some(Instant::now()),
        };
        receipts.lock().unwrap().entry(123).or_default().pending = Some(pending);
        let answer = async {
            let (uri, _, _, _, reply) = rx.recv().await.unwrap();
            assert_eq!(uri.path(), "/x/web-interface/archive/relation");
            reply
                .send(json!({"code":0,"data":{"coin":0,"like":0,"attention":0,"favorite":0}}))
                .unwrap();
            let (uri, _, _, _, reply) = rx.recv().await.unwrap();
            assert_eq!(uri.path(), "/x/web-interface/archive/coins");
            // 另一轮核实先结束，下一次用户提交已占位，本次明细才返回。
            pending.verify_after = None;
            receipts.lock().unwrap().get_mut(&123).unwrap().pending = Some(pending);
            reply.send(json!({"code":0,"data":{"multiply":1}})).unwrap();
        };
        let (result, ()) = tokio::join!(status(&service, session, 123, true), answer);
        assert_eq!(result.unwrap().coins, 1);
        let all = receipts.lock().unwrap();
        assert_eq!(all[&123].confirmed, 1);
        assert!(all[&123].pending == Some(pending));
    }

    #[tokio::test]
    async fn checks_coin_capacity_ownership_and_folder_deltas() {
        let (service, mut rx) = setup().await;
        service.set_test_authenticated(42).await;
        let session = service.session().await.unwrap();
        let video = Video {
            aid: "123".into(),
            uid: "98".into(),
            name: "作者".into(),
            limit: 2,
            ..Default::default()
        };
        crate::contract_tests::assert_fixture("interaction-video", &video);
        let action = |a| prepare(&service, session, &video, a);
        for bad in [
            Write::Follow {
                uid: "99".into(),
                active: true,
            },
            Write::Coin {
                amount: 2,
                liked: false,
                previous: 1,
            },
            Write::Save {
                add: vec!["7".into()],
                remove: vec!["7".into()],
            },
            Write::Send {
                message: " ".into(),
                root: None,
                parent: None,
            },
            Write::CommentLike {
                rpid: "0".into(),
                active: true,
            },
        ] {
            assert!(action(bad).await.is_err());
        }
        assert!(rx.try_recv().is_err());
        let (_, fields) = action(Write::Save {
            add: vec!["7".into(), "8".into()],
            remove: vec!["9".into()],
        })
        .await
        .unwrap();
        assert!(
            fields.contains(&("add_media_ids", "7,8".into()))
                && fields.contains(&("del_media_ids", "9".into()))
        );
        let (result, ()) = tokio::join!(
            action(Write::Coin {
                amount: 1,
                previous: 1,
                liked: false
            }),
            async {
                let (_, _, _, _, answer) = rx.recv().await.unwrap();
                answer
                    .send(json!({"code":0,"data":{"like":0,"favorite":1,"coin":2,"attention":1}}))
                    .unwrap();
            }
        );
        assert!(matches!(result, Err(ApiError::Denied)));
        let (result, ()) = tokio::join!(action(Write::Delete { rpid: "55".into() }), async {
            let (_, _, _, _, answer) = rx.recv().await.unwrap();
            answer
                .send(json!({"code":0,"data":{"oid":123,"rpid":55,"mid":98}}))
                .unwrap();
        });
        assert!(matches!(result, Err(ApiError::Denied)));
    }
}
