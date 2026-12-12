use serde::Deserialize;

use super::{
    blocks::{self, Block},
    invalid_response, valid_token, FeishuClient,
};
use crate::{
    content::Article,
    shared::errors::{AppError, AppResult},
};

#[derive(Deserialize)]
struct Document {
    title: String,
    revision_id: i64,
}

impl FeishuClient<'_> {
    fn document(&self, token: &str) -> AppResult<Document> {
        #[derive(Deserialize)]
        struct Data {
            document: Document,
        }
        if !valid_token(token) {
            return Err(invalid_response());
        }
        self.json::<Data>(&format!("/docx/v1/documents/{token}"), &[])
            .map(|data| data.document)
    }

    pub fn document_title(&self, token: &str) -> AppResult<String> {
        Ok(self.document(token)?.title)
    }

    pub fn article(&self, token: &str, identity: &str) -> AppResult<Article> {
        let document = self.document(token)?;
        let items: Vec<Block> = self.pages(
            &format!("/docx/v1/documents/{token}/blocks"),
            &[("page_size", "500")],
        )?;
        if document.revision_id != self.document(token)?.revision_id {
            return Err(AppError::new(
                "feishu_revision_changed",
                "读取期间飞书文档发生变化，请重试。",
            ));
        }
        blocks::convert(identity, token, document.title, items)
    }
}
