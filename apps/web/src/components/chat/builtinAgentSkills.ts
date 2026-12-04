import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts";

function makeSkill(
  name: string,
  displayName: string,
  description: string,
  scope = "system",
): ServerProviderSkill {
  return {
    name,
    displayName,
    description,
    shortDescription: description,
    scope,
    path: `/system/skills/${name}/SKILL.md`,
    userInvocable: true,
    enabled: true,
  } as ServerProviderSkill;
}

const HAKIMI_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  makeSkill("ask-claude", "召唤封号大王", "将复杂编码/审查任务委派给 封号大王 (Claude)"),
  makeSkill("ask-gpt", "召唤狗屁通", "将深度推理/交叉评审任务委派给 狗屁通 (GPT)"),
  makeSkill("generative_ui", "交互可视化 UI", "生成可交互的 HTML/SVG 图表、仪表盘与演示界面"),
  makeSkill("run-workflow", "多智能体工作流", "编排并行或分阶段的多智能体协同任务"),
  makeSkill("automation", "定时自动化任务", "设计与创建定时或周期性后台自动任务"),
  makeSkill("antigravity_guide", "Antigravity 指南", "查询 Antigravity 自定义、插件与快捷命令用法"),
];

const CLAUDE_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  makeSkill("code-review", "深度代码审查", "逐行检查架构边界、潜在 Bug、并发与边界条件"),
  makeSkill("architect", "系统架构规划", "拆解模块依赖、接口契约与分步实施蓝图"),
  makeSkill("debug-root-cause", "疑难根因排查", "沿调用链定位真实根因并给出最小安全补丁"),
  makeSkill("refactor-clean", "代码重构与单测", "消除重复逻辑、降低嵌套复杂度并补齐测试"),
  makeSkill("security-audit", "安全与权限审计", "排查注入、鉴权绕过、密钥泄露等安全风险"),
  makeSkill("paper-polish", "学术论文精修", "中英学术表达润色、审稿意见逐条回复"),
];

const GPT_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  makeSkill("second-opinion", "双模型交叉复核", "独立审视现有方案并给出反例与替代思路"),
  makeSkill("deep-debug", "复杂逻辑推演", "针对状态机、异步竞态与算法边界进行严格推演"),
  makeSkill("test-plan", "测试矩阵设计", "生成覆盖正常路径、边界与异常恢复的测试用例"),
];

const DEEPSEEK_SKILLS: ReadonlyArray<ServerProviderSkill> = [
  makeSkill("deep-reason", "深度思考推演", "启用高强度思维链逐步拆解复杂工程与逻辑难题"),
  makeSkill("algorithm-opt", "算法与性能优化", "分析时间/空间复杂度并给出高性能重构实现"),
  makeSkill("math-verify", "数学与公式推导", "严格推导公式、概率统计与数值稳定性验证"),
  makeSkill("fast-impl", "快速编码实现", "高效生成结构清晰、可直接运行的模块与单元测试"),
];

export function mergeBuiltinProviderSkills(
  provider: ServerProvider | null | undefined,
  discovered: ReadonlyArray<ServerProviderSkill>,
): ReadonlyArray<ServerProviderSkill> {
  if (!provider) return discovered;

  let builtins: ReadonlyArray<ServerProviderSkill> = [];
  if (provider.driver === "antigravity") {
    builtins = HAKIMI_SKILLS;
  } else if (provider.driver === "claudeAgent") {
    builtins = CLAUDE_SKILLS;
  } else if (provider.driver === "codex") {
    builtins = GPT_SKILLS;
  } else if (provider.instanceId === "deepseekHarness") {
    builtins = DEEPSEEK_SKILLS;
  }

  if (builtins.length === 0) return discovered;

  const seen = new Set(discovered.map((s) => s.name));
  const merged = [...discovered];
  for (const skill of builtins) {
    if (!seen.has(skill.name)) {
      seen.add(skill.name);
      merged.push(skill);
    }
  }
  return merged;
}
