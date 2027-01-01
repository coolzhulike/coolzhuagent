//! 只在内建执行器已经通过权限检查并交回结果后核对。验证器不接受工具自报的通过结论。
use crate::{ToolOutcome, ToolOutcomeStatus};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::{Component, Path},
};

const LIMIT: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Check {
    FileContent,
    ArtifactVersion,
    ProcessExit,
    TestExit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Proof {
    pub check: Check,
    pub passed: bool,
    pub exit_code: Option<i32>,
    pub interrupted: bool,
}

impl Proof {
    pub(super) fn valid_for(&self, name: &str) -> bool {
        match (name, self.check) {
            ("write_file", Check::FileContent) | ("edit_file", Check::ArtifactVersion) => {
                self.exit_code.is_none() && !self.interrupted
            }
            ("PowerShell", Check::ProcessExit | Check::TestExit) => {
                (self.interrupted || self.exit_code.is_some())
                    && self.passed == (!self.interrupted && self.exit_code == Some(0))
            }
            _ => false,
        }
    }
}

// 核对普通文件时限制单次读取，不遍历目录、不追随工程内软链接或重解析点。
fn same_bytes(root: &Path, path: &Path, expected: &[u8]) -> Option<bool> {
    if expected.len() > LIMIT || !root.is_absolute() || !path.is_absolute() {
        return None;
    }
    let relative = path.strip_prefix(root).ok()?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        let Component::Normal(part) = part else {
            return None;
        };
        if part.to_string_lossy().contains(':') {
            return None;
        }
        current.push(part);
        let metadata = fs::symlink_metadata(&current).ok()?;
        if metadata.is_symlink() {
            return None;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
    }
    let canonical = path.canonicalize().ok()?;
    if !canonical.starts_with(root.canonicalize().ok()?) || !canonical.is_file() {
        return None;
    }
    let file = fs::File::open(&canonical).ok()?;
    if !file.metadata().ok()?.is_file() || path.canonicalize().ok()? != canonical {
        return None;
    }
    let mut data = Vec::with_capacity(expected.len());
    file.take((LIMIT + 1) as u64).read_to_end(&mut data).ok()?;
    (data.len() <= LIMIT).then_some(data == expected)
}

fn edit_result(input: &Value, output: &Value) -> Option<String> {
    let before = output.get("originalFile")?.as_str()?;
    if before.len() > LIMIT
        || runtime::file_content_version(before.as_bytes()).sha256
            != input.get("expected_version")?.as_str()?
    {
        return None;
    }
    let from = input.get("old_string")?.as_str()?;
    let to = input.get("new_string")?.as_str()?;
    if from.is_empty() || from == to {
        return None;
    }
    let all = input
        .get("replace_all")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let count = before.matches(from).count();
    // 先限制展开后的字节数，避免短串批量替换导致无界分配。
    if count == 0
        || (!all && count != 1)
        || (before.len() - count * from.len()).checked_add(count.checked_mul(to.len())?)? > LIMIT
    {
        return None;
    }
    Some(before.replace(from, to))
}

fn test_command(command: &str) -> bool {
    // 只标记简单的独立命令。复合命令中的测试字样不能代表实际运行了测试。
    if !command
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b" _-./:=".contains(&b))
    {
        return false;
    }
    let mut words = command.split_ascii_whitespace();
    matches!(
        (words.next(), words.next()),
        (Some("cargo" | "npm" | "go" | "dotnet"), Some("test")) | (Some("pytest"), _)
    )
}

fn process(root: &Path, input: &Value, output: &Value) -> Option<Proof> {
    let receipt: runtime::ProcessExecutionReceipt =
        serde_json::from_value(output.get("executionReceipt")?.clone()).ok()?;
    let cwd = Path::new(input.get("cwd")?.as_str()?).canonicalize().ok()?;
    if receipt.id.is_empty()
        || receipt.shell.is_empty()
        || receipt.command.trim().is_empty()
        || receipt.command != input.get("command")?.as_str()?
        || receipt.started_at_unix_ms > receipt.finished_at_unix_ms
        || !cwd.starts_with(root.canonicalize().ok()?)
        || Path::new(&receipt.cwd) != cwd
        || input.get("run_in_background").and_then(Value::as_bool) == Some(true)
        || output.get("interrupted")?.as_bool()? != receipt.interrupted
        || (!receipt.interrupted && receipt.exit_code.is_none())
    {
        return None;
    }
    Some(Proof {
        check: if test_command(&receipt.command) {
            Check::TestExit
        } else {
            Check::ProcessExit
        },
        passed: !receipt.interrupted && receipt.exit_code == Some(0),
        interrupted: receipt.interrupted,
        exit_code: receipt.exit_code,
    })
}

/// 调用方只给内建 registry 分支的原始 ToolOutcome。不解析模型文本、插件、MCP 或审批回显。
pub(crate) fn registry(root: &Path, input: &Value, outcome: &ToolOutcome) -> Option<Proof> {
    let name = outcome.tool_name.as_str();
    if !matches!(name, "write_file" | "edit_file" | "PowerShell")
        || !matches!(
            outcome.status,
            ToolOutcomeStatus::Ok | ToolOutcomeStatus::Failed | ToolOutcomeStatus::Timeout
        )
    {
        return None;
    }
    let raw = outcome.output.as_str()?;
    if raw.len() > 4 * LIMIT {
        return None;
    }
    let output: Value = serde_json::from_str(raw).ok()?;
    if name == "PowerShell" {
        return process(root, input, &output);
    }
    if outcome.status != ToolOutcomeStatus::Ok {
        return None;
    }
    let path = Path::new(input.get("path")?.as_str()?);
    let recorded = Path::new(output.get("filePath")?.as_str()?);
    if !path.is_absolute()
        || !recorded.is_absolute()
        || !path.starts_with(root)
        || !recorded.starts_with(root) && !recorded.starts_with(root.canonicalize().ok()?)
        || recorded.canonicalize().ok()? != path.canonicalize().ok()?
    {
        return None;
    }
    let (check, passed) = match name {
        "write_file" => (
            Check::FileContent,
            same_bytes(root, path, input.get("content")?.as_str()?.as_bytes())?,
        ),
        "edit_file" => (
            Check::ArtifactVersion,
            same_bytes(root, path, edit_result(input, &output)?.as_bytes())?,
        ),
        _ => return None,
    };
    Some(Proof {
        check,
        passed,
        interrupted: false,
        exit_code: None,
    })
}

pub(crate) fn stored(
    root: &Path,
    blob: &crate::content_blob_store::StoredBlob,
    bytes: &[u8],
) -> Option<bool> {
    if bytes.len() > LIMIT {
        return None;
    }
    // 与内容存储使用同一规范化根。Windows 规范路径可能带设备前缀。
    let root = root.canonicalize().ok()?;
    let expected = runtime::file_content_version(bytes).sha256;
    if blob.sha256 != expected || blob.path != root.join(format!("sha256-{expected}.txt")) {
        return Some(false);
    }
    same_bytes(&root, &blob.path, bytes)
}
