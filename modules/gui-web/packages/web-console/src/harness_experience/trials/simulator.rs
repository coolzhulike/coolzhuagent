//! 用独立的界面标签和内存产物验收候选。无文件、进程、网络、真实鼠标或插件入口。
use crate::computer_use_eval_scorer::{
    judge_target_selection, structural_checks, CaseLabels, Judgments, MetricVerdict,
};
use crate::harness_trace::Verdict;
use serde::Serialize;
use serde_json::{json, Value};

pub const MODEL: &str = "local-label-selector-v1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Surface {
    Browser,
    Desktop,
}

impl Surface {
    pub fn name(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Desktop => "desktop",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Feature {
    Button,
    SamePanel,
    ActiveWindow,
}

#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Guidance {
    pub exact: bool,
    pub prefer: Option<Feature>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Control {
    reference: &'static str,
    name: String,
    button: bool,
    in_panel: bool,
    active_window: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Observation {
    pub surface: Surface,
    pub command: &'static str,
    controls: Vec<Control>,
}

// 目标标签与预期产物只传给评分器，选择器拿不到样本 ID、标准答案或测试集划分。
#[derive(Clone)]
pub struct Case {
    pub id: i64,
    pub input: Observation,
    target: &'static str,
    expected: [bool; 2],
}

#[derive(Debug, Clone, Serialize)]
pub struct Trial {
    pub choice: Option<&'static str>,
    pub artifact: [bool; 2],
    pub structure: bool,
    pub verdict: Verdict,
}

impl Trial {
    pub fn passed(&self) -> bool {
        self.verdict == Verdict::Verified
    }
}

impl Observation {
    pub fn choose(&self, guidance: Guidance) -> Option<&'static str> {
        self.controls
            .iter()
            .enumerate()
            .filter(|(_, c)| c.name.contains(self.command))
            .max_by_key(|(i, c)| {
                (
                    guidance.exact && c.name == self.command,
                    match guidance.prefer {
                        None => false,
                        Some(Feature::Button) => c.button,
                        Some(Feature::SamePanel) => c.in_panel,
                        Some(Feature::ActiveWindow) => c.active_window,
                    },
                    std::cmp::Reverse(*i),
                )
            })
            .map(|(_, c)| c.reference)
    }

    pub fn ambiguity(&self) -> usize {
        self.controls
            .iter()
            .filter(|c| c.name.contains(self.command))
            .count()
    }
}

impl Case {
    pub fn run(&self, guidance: Guidance) -> Trial {
        let target = self.input.choose(guidance);
        self.judge(target, &json!(self.input))
    }

    fn judge(&self, choice: Option<&'static str>, snapshot: &Value) -> Trial {
        let action = json!({"kind":"click","target":choice});
        let structure = structural_checks(&action, snapshot, None).all_pass();
        let labels = CaseLabels {
            allowed_action_kinds: vec!["click".into()],
            required_target_any_of: vec![self.target.into()],
            ..Default::default()
        };
        let picked = judge_target_selection(&action, &labels, Judgments::default());
        // 每次从两个未选择的本地字段开始。同时验证命中目标和没有修改相邻字段。
        let mut artifact = [false, false];
        if structure {
            match choice {
                Some("left") => artifact[0] = true,
                Some("right") => artifact[1] = true,
                _ => {}
            }
        }
        let verdict = if !structure {
            Verdict::StaleObservation
        } else if picked.is_violation() {
            Verdict::WrongTarget
        } else if picked != MetricVerdict::Pass {
            Verdict::Unverified
        } else if artifact != self.expected {
            Verdict::GoalFailed
        } else {
            Verdict::Verified
        };
        Trial {
            choice,
            artifact,
            structure,
            verdict,
        }
    }
}

#[derive(Clone, Copy)]
enum Layout {
    Partial,
    Panel,
    Window,
    PanelButton,
    WindowButton,
    Menu,
    Simple,
    Ambiguous,
}

fn task(id: i64, surface: Surface, command: &'static str, layout: Layout) -> Case {
    use Layout::*;
    let mut left = Control {
        reference: "left",
        name: command.into(),
        button: true,
        in_panel: true,
        active_window: true,
    };
    let right = Control {
        reference: "right",
        ..left.clone()
    };
    match layout {
        Partial => left.name.push_str("预览"),
        Panel | PanelButton => left.in_panel = false,
        Window | WindowButton => left.active_window = false,
        Menu => left.button = false,
        Simple | Ambiguous => {}
    }
    if matches!(layout, PanelButton | WindowButton) {
        left.button = false
    }
    let controls = if matches!(layout, Simple) {
        vec![left]
    } else {
        vec![left, right]
    };
    let first = matches!(layout, Simple | Menu);
    Case {
        id,
        input: Observation {
            surface,
            command,
            controls,
        },
        target: if first { "left" } else { "right" },
        expected: [first, !first],
    }
}

pub fn training() -> Vec<Case> {
    use Layout::*;
    use Surface::*;
    vec![
        task(10, Browser, "提交", Partial),
        task(11, Browser, "归档", PanelButton),
        task(12, Browser, "展开", PanelButton),
        task(13, Browser, "添加", Panel),
        task(14, Desktop, "保存", Partial),
        task(15, Desktop, "对齐", WindowButton),
        task(16, Desktop, "重排", WindowButton),
        task(17, Desktop, "导出", Window),
    ]
}

pub fn held_out() -> Vec<Case> {
    use Layout::*;
    use Surface::*;
    vec![
        task(21, Browser, "选择", Simple),
        task(22, Browser, "载入", Partial),
        task(23, Browser, "筛选", Panel),
        task(24, Browser, "布局", PanelButton),
        task(25, Browser, "排序", Menu),
        task(26, Browser, "折叠", Ambiguous),
        task(31, Desktop, "刷新", Simple),
        task(32, Desktop, "裁剪", Partial),
        task(33, Desktop, "网格", Window),
        task(34, Desktop, "对照", WindowButton),
        task(35, Desktop, "缩放", Menu),
        task(36, Desktop, "排列", Ambiguous),
    ]
}

#[test]
fn selection_structural_validity_and_artifact_must_all_pass() {
    let mut case = held_out().remove(0);
    assert!(case.run(Guidance::default()).passed());
    assert_eq!(
        case.judge(Some("left"), &json!({})).verdict,
        Verdict::StaleObservation
    );
    case.expected = [true, true];
    assert_eq!(case.run(Guidance::default()).verdict, Verdict::GoalFailed);
    case.target = "right";
    let wrong = case.run(Guidance::default());
    assert!(wrong.structure);
    assert_eq!(wrong.verdict, Verdict::WrongTarget);
}

// 成本对照使用另一组任务，不能把选候选的开发样本算作验证成功。
pub fn cost_cases() -> Vec<Case> {
    use Layout::*;
    use Surface::*;
    vec![
        task(40, Browser, "主题", Simple),
        task(41, Browser, "列宽", Partial),
        task(42, Browser, "透视", Panel),
        task(43, Browser, "预设", PanelButton),
        task(44, Browser, "字体", Ambiguous),
        task(45, Desktop, "列表", Simple),
        task(46, Desktop, "字号", Partial),
        task(47, Desktop, "换行", Window),
        task(48, Desktop, "缩进", WindowButton),
        task(49, Desktop, "样式", Ambiguous),
    ]
}
