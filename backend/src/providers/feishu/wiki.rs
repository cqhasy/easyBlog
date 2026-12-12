use serde::Deserialize;

use super::{invalid_response, valid_token, FeishuClient};
use crate::shared::errors::AppResult;

#[derive(Clone, Deserialize)]
pub struct WikiNode {
    pub node_token: String,
    pub obj_token: String,
    pub obj_type: String,
    pub title: String,
    pub space_id: String,
    pub has_child: bool,
    #[serde(default)]
    pub parent_node_token: String,
}

impl WikiNode {
    fn validate(self) -> AppResult<Self> {
        if valid_token(&self.node_token)
            && valid_token(&self.obj_token)
            && valid_token(&self.space_id)
        {
            Ok(self)
        } else {
            Err(invalid_response())
        }
    }

    pub fn is_docx(&self) -> bool {
        self.obj_type == "docx"
    }
}

impl FeishuClient<'_> {
    pub fn wiki_node(&self, token: &str) -> AppResult<WikiNode> {
        #[derive(Deserialize)]
        struct Data {
            node: WikiNode,
        }
        let data: Data = self.json("/wiki/v2/spaces/get_node", &[("token", token)])?;
        let node = data.node.validate()?;
        if node.node_token != token {
            return Err(invalid_response());
        }
        Ok(node)
    }

    pub fn wiki_children(&self, parent: &WikiNode) -> AppResult<Vec<WikiNode>> {
        let children: Vec<WikiNode> = self.pages(
            &format!("/wiki/v2/spaces/{}/nodes", parent.space_id),
            &[
                ("parent_node_token", &parent.node_token),
                ("page_size", "50"),
            ],
        )?;
        children.into_iter().map(WikiNode::validate).collect()
    }
}
