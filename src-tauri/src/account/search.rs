use super::{AccountService, ApiError, Session};
use crate::search::{
    SearchAttemptError, SearchClient, SearchIdentity, SearchRequest, SearchVideo,
    SEARCH_LOGIN_ERROR, SEARCH_PATH,
};
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use std::sync::Arc;

struct AccountIdentity<'a> {
    account: &'a AccountService,
    session: Session,
}

fn attempt_error(error: ApiError) -> SearchAttemptError {
    match error {
        ApiError::Restricted => SearchAttemptError::Restricted(None),
        ApiError::Login => SearchAttemptError::Fatal(SEARCH_LOGIN_ERROR.into()),
        error => SearchAttemptError::Fatal(error.message()),
    }
}

impl SearchIdentity for AccountIdentity<'_> {
    const NAME: &'static str = "account";

    async fn wbi_key(&self, refresh: bool) -> Result<String, SearchAttemptError> {
        self.account
            .wbi_key(self.session, refresh)
            .await
            .map_err(attempt_error)
    }

    async fn request(&self, query: &str) -> Result<reqwest::RequestBuilder, SearchAttemptError> {
        let guard = self
            .account
            .authenticated(self.session)
            .await
            .map_err(attempt_error)?;
        let cookie = guard._guard.credentials.as_ref().unwrap().cookie_header();
        let client = &self.account.client;
        Ok(client
            .http
            .get(format!("{}{SEARCH_PATH}?{query}", client.api_base))
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie))
    }
}

impl AccountService {
    /// 仅供搜索页的手动搜索：用户点「用账号搜索」，或游客没搜到时补搜一次，以及它们的分页。缓存与受限状态随账号会话一同失效。
    pub(crate) async fn search(
        &self,
        client: &SearchClient,
        request: SearchRequest<'_>,
    ) -> Result<Vec<SearchVideo>, String> {
        let login = |_| SEARCH_LOGIN_ERROR.to_owned();
        let session = self.session().await.map_err(login)?;
        let state = Arc::clone(
            &self
                .authenticated(session)
                .await
                .map_err(login)?
                ._guard
                .search,
        );
        let identity = AccountIdentity {
            account: self,
            session,
        };
        let result = client.search_as(&identity, &state, request).await;
        if result
            .as_ref()
            .is_err_and(|error| error == SEARCH_LOGIN_ERROR)
        {
            self.drop_personal(session).await;
        }
        // 等待期间退出或切换账号时丢弃结果。
        let _guard = self.authenticated(session).await.map_err(login)?;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::tests::setup;
    use crate::GuestPlayurlClient;
    use axum::{response::IntoResponse, Json};
    use serde_json::{json, Value};
    use std::time::Instant;

    const RESTRICTED: &str = "SEARCH_TEMPORARILY_RESTRICTED";

    fn client() -> SearchClient {
        let guest = Arc::new(GuestPlayurlClient::new().unwrap());
        SearchClient::new(Default::default(), guest).unwrap()
    }

    fn page(title: &str) -> Value {
        json!({"code": 0, "message": "ok", "data": {"result": [{
            "type": "video", "bvid": "BV0000000001", "title": title,
            "author": "test", "pic": "", "duration": "3:00"
        }]}})
    }

    #[tokio::test]
    async fn account_pages_never_cross_sessions_or_lift_the_guest_restriction() {
        let (service, mut rx) = setup().await;
        let client = client();
        client.session.restrict(Instant::now(), None);
        let request = SearchRequest::new("合成词");
        assert_eq!(
            service.search(&client, request).await.unwrap_err(),
            SEARCH_LOGIN_ERROR
        );

        for (uid, title) in [(1, "甲"), (2, "乙")] {
            service.set_test_authenticated(uid).await;
            service.state.write().await.auth_wbi_cache = Some("key".into());
            service.state.write().await.checked_at = Some(super::super::now_ms());
            let (result, _) = tokio::join!(service.search(&client, request), async {
                let (uri, headers, reply) = rx.recv().await.unwrap();
                assert_eq!(uri.path(), SEARCH_PATH);
                let cookie = headers["cookie"].to_str().unwrap();
                assert!(cookie.contains(&format!("synthetic-session-{uid}")));
                reply.send(Json(page(title)).into_response()).unwrap();
            });
            assert_eq!(result.unwrap()[0].title, title);
            let cached = service.search(&client, request).await.unwrap();
            assert_eq!(cached[0].title, title);
            assert!(rx.try_recv().is_err());
        }

        // 账号搜索成功不解除游客受限，游客自动请求仍被拦下。
        let automatic = SearchRequest {
            manual: false,
            ..request
        };
        assert_eq!(client.search_page(automatic).await.unwrap_err(), RESTRICTED);

        let other = SearchRequest::new("受限词");
        let (result, _) = tokio::join!(service.search(&client, other), async {
            let (_, _, reply) = rx.recv().await.unwrap();
            reply
                .send(Json(json!({"code": -352})).into_response())
                .unwrap();
        });
        assert_eq!(result.unwrap_err(), RESTRICTED);
        assert!(rx.try_recv().is_err(), "受限后不重发，也不换身份");
        // 账号受限后同一会话的自动请求停止。
        let next = SearchRequest {
            page: 2,
            manual: false,
            ..other
        };
        assert_eq!(service.search(&client, next).await.unwrap_err(), RESTRICTED);
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn results_are_dropped_when_the_account_changes_or_the_login_is_rejected() {
        let (service, mut rx) = setup().await;
        let client = client();
        let request = SearchRequest::new("合成词");
        let ready = || async {
            service.set_test_authenticated(1).await;
            service.state.write().await.auth_wbi_cache = Some("key".into());
            service.state.write().await.checked_at = Some(super::super::now_ms());
        };
        ready().await;
        let (result, _) = tokio::join!(service.search(&client, request), async {
            let (_, _, reply) = rx.recv().await.unwrap();
            service.set_test_authenticated(2).await;
            reply.send(Json(page("迟到")).into_response()).unwrap();
        });
        assert_eq!(result.unwrap_err(), SEARCH_LOGIN_ERROR);

        ready().await;
        let before = service.session().await.unwrap();
        let (result, _) = tokio::join!(service.search(&client, request), async {
            let (_, _, reply) = rx.recv().await.unwrap();
            reply
                .send(Json(json!({"code": -101})).into_response())
                .unwrap();
        });
        assert_eq!(result.unwrap_err(), SEARCH_LOGIN_ERROR);
        assert!(service.authenticated(before).await.is_err());
    }
}
