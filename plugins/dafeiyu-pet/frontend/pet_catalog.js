// 大肥鱼动态灵宠 — 开源标准素材清单与本地零 Token 语料库
// 素材来源：PC2005-cloud/dsh-pet (MIT) + vlln/whale-girl (MIT) + Sutera-Diffusus/dsh-whale-musume (MIT)

export const DSH_PET_CLIPS = {
  idle: { file: "idle.webm", loop: true, label: "待机呼吸" },
  look_around: { file: "look_around.webm", loop: false, durMs: 3600, label: "东张西望" },
  bubbles: { file: "bubbles.webm", loop: false, durMs: 3600, label: "吐泡泡" },
  walk: { file: "walk.webm", loop: true, label: "开心小跑" },
  float_step: { file: "float_step.webm", loop: true, label: "漂浮踏步" },
  crab_walk: { file: "crab_walk.webm", loop: true, label: "横着溜达" },
  hungry: { file: "hungry.webm", loop: false, durMs: 3200, label: "期待开饭" },
  eat_rice: { file: "eat_rice.webm", loop: false, durMs: 4200, label: "干白米饭" },
  eat_bowl: { file: "eat_bowl.webm", loop: false, durMs: 4200, label: "端碗干饭" },
  eat_onigiri: { file: "eat_onigiri.webm", loop: false, durMs: 4000, label: "炫饭团" },
  eat_breakfast: { file: "eat_breakfast.webm", loop: false, durMs: 4200, label: "吃早餐" },
  eat_lunch: { file: "eat_lunch.webm", loop: false, durMs: 4200, label: "吃午餐" },
  eat_dinner: { file: "eat_dinner.webm", loop: false, durMs: 4400, label: "吃晚餐" },
  eat_snack_caught: { file: "eat_snack_caught.webm", loop: false, durMs: 3800, label: "偷吃被抓" },
  yawn: { file: "yawn.webm", loop: false, durMs: 3600, label: "哈欠连天" },
  sleep_start: { file: "sleep_start.webm", loop: false, durMs: 2800, label: "准备入睡" },
  sleep_loop: { file: "sleep_loop.webm", loop: true, label: "呼呼大睡" },
  sleep_wake: { file: "sleep_wake.webm", loop: false, durMs: 3000, label: "揉眼睡醒" },
  doze_wake: { file: "doze_wake.webm", loop: false, durMs: 3200, label: "惊醒" },
  stretch: { file: "stretch.webm", loop: false, durMs: 4000, label: "超大伸懒腰" },
  tap_desk: { file: "tap_desk.webm", loop: false, durMs: 3800, label: "敲桌提醒" },
  tail_slap: { file: "tail_slap.webm", loop: false, durMs: 3800, label: "甩尾提醒" },
  water_gun: { file: "water_gun.webm", loop: false, durMs: 3800, label: "提醒喝水" },
  wave: { file: "wave.webm", loop: false, durMs: 3400, label: "元气挥手" },
  happy_jump: { file: "happy_jump.webm", loop: false, durMs: 3600, label: "开心跃动" },
  shy: { file: "shy.webm", loop: false, durMs: 3400, label: "害羞惊讶" },
  giggle: { file: "giggle.webm", loop: false, durMs: 3600, label: "咯咯笑" },
  tsundere: { file: "tsundere.webm", loop: false, durMs: 3400, label: "傲娇哼哼" },
  curtsy: { file: "curtsy.webm", loop: false, durMs: 3400, label: "女仆行礼" },
  drag: { file: "drag.webm", loop: true, label: "悬空晃悠" },
  coding: { file: "coding.webm", loop: true, label: "陪你敲代码" },
  work_busy: { file: "work_busy.webm", loop: true, label: "忙碌干活" },
  work_think: { file: "work_think.webm", loop: true, label: "思考冒泡" },
  work_wait: { file: "work_wait.webm", loop: true, label: "踱步等你" },
  work_celebrate: { file: "work_celebrate.webm", loop: false, durMs: 4200, label: "雀跃庆祝" },
  work_error: { file: "work_error.webm", loop: false, durMs: 4200, label: "冒汗叹气" },
  hum: { file: "hum.webm", loop: false, durMs: 4000, label: "悠闲哼歌" },
  eat_token: { file: "eat_token.webm", loop: false, durMs: 4200, label: "炫 Token" },
  bal_full: { file: "bal_full.webm", loop: false, durMs: 4200, label: "钱袋满溢" },
  bal_jingle: { file: "bal_jingle.webm", loop: false, durMs: 4000, label: "金袋叮当" },
  bal_ok: { file: "bal_ok.webm", loop: false, durMs: 3800, label: "钱袋如常" },
  bal_frown: { file: "bal_frown.webm", loop: false, durMs: 4000, label: "数金皱眉" },
  bal_empty: { file: "bal_empty.webm", loop: false, durMs: 4000, label: "袋空如洗" },
  bal_broke: { file: "bal_broke.webm", loop: false, durMs: 4200, label: "分文不剩" },
  dizzy: { file: "dizzy.webm", loop: false, durMs: 3600, label: "眩晕扶额" },
  rubik: { file: "rubik.webm", loop: false, durMs: 4400, label: "专心玩魔方" },
  pet_cat: { file: "pet_cat.webm", loop: false, durMs: 4400, label: "撸小猫咪" },
  dance: { file: "dance.webm", loop: false, durMs: 4600, label: "可爱宅舞" },
  violin: { file: "violin.webm", loop: false, durMs: 4600, label: "拉小提琴" },
  christmas_tree: { file: "christmas_tree.webm", loop: false, durMs: 5000, label: "装点圣诞树" },
};

// 高频动作优先预加载到浏览器内存（切换零延迟）
export const PRELOAD_CLIPS = [
  "idle",
  "walk",
  "wave",
  "eat_rice",
  "happy_jump",
  "stretch",
  "coding",
  "bal_jingle",
];

// vlln/whale-girl (MIT) 原版 15 组 PNG 精灵图元数据（每帧固定 256x256 水平排列）
export const WHALE_GIRL_SPRITES = {
  idle: { sheet: "idle.png", frames: 3, fps: 2, playback: "blink" },
  working: { sheet: "working.png", frames: 3, fps: 3, playback: "loop" },
  celebrate: { sheet: "celebrate.png", frames: 3, fps: 4, playback: "loop" },
  error: { sheet: "error.png", frames: 2, fps: 6, motion: "shake", playback: "loop" },
  disappointed: { sheet: "disappointed.png", frames: 2, fps: 2, playback: "loop" },
  joy: { sheet: "joy.png", frames: 2, fps: 5, playback: "loop" },
  eat: { sheet: "eat.png", frames: 3, fps: 7, playback: "loop" },
  play: { sheet: "play.png", frames: 3, fps: 4, playback: "loop" },
  drag: { sheet: "drag.png", frames: 1, fps: 5, motion: "tilt", playback: "loop" },
  walk: { sheet: "walk.png", frames: 3, fps: 6, playback: "pingpong" },
  sleep: { sheet: "sleep.png", frames: 2, fps: 1.5, playback: "loop" },
  wake: { sheet: "wake.png", frames: 2, fps: 3, playback: "once", frameMs: [900, 260] },
  welcome: { sheet: "welcome.png", frames: 2, fps: 3, playback: "loop" },
  think: { sheet: "think.png", frames: 1, fps: 2, motion: "float", playback: "loop" },
  wait: { sheet: "wait.png", frames: 1, fps: 2, motion: "wiggle", playback: "loop" },
};

// 将 37 个精细动作映射到 whale-girl 的 15 个标准状态
export const ACTION_TO_WHALE_GIRL = {
  idle: "idle",
  look_around: "wait",
  bubbles: "play",
  walk: "walk",
  float_step: "walk",
  crab_walk: "walk",
  hungry: "wait",
  eat_rice: "eat",
  eat_bowl: "eat",
  eat_onigiri: "eat",
  eat_breakfast: "eat",
  eat_lunch: "eat",
  eat_dinner: "eat",
  eat_snack_caught: "eat",
  yawn: "sleep",
  sleep_start: "sleep",
  sleep_loop: "sleep",
  sleep_wake: "wake",
  doze_wake: "wake",
  stretch: "welcome",
  tap_desk: "play",
  tail_slap: "play",
  water_gun: "play",
  wave: "welcome",
  happy_jump: "joy",
  shy: "joy",
  giggle: "joy",
  tsundere: "disappointed",
  curtsy: "welcome",
  drag: "drag",
  coding: "working",
  work_busy: "working",
  work_think: "think",
  work_wait: "wait",
  work_celebrate: "celebrate",
  work_error: "error",
  hum: "play",
  eat_token: "eat",
  bal_full: "celebrate",
  bal_jingle: "joy",
  bal_ok: "idle",
  bal_frown: "think",
  bal_empty: "disappointed",
  bal_broke: "error",
  dizzy: "error",
  rubik: "think",
  pet_cat: "play",
  dance: "celebrate",
  violin: "play",
  christmas_tree: "celebrate",
};

export const LINES = {
  morning: [
    "早安呀！大肥鱼今天也元气满满，先来口热乎白米饭吗？",
    "新的一天开始啦，记得喝第一杯温水再开工哦～",
    "早上好！我会乖乖帮你盯着所有 Agent 线程的 ✨",
  ],
  noon: [
    "到午饭时间啦～大肥鱼肚子咕噜咕噜叫了，你也别忘了吃饭！",
    "中午记得歇会儿眼睛，大肥鱼先去端一碗大白饭 🍚",
    "午间补给时间！吃饱才有力气继续写代码呀～",
  ],
  afternoon: [
    "下午容易犯困，起来伸个大懒腰、喝口水提提神吧 💧",
    "大肥鱼正在小窝里巡逻～有想法随时点我聊聊哦",
    "呼噜呼噜吐泡泡…下午茶时间到，要不要投喂我一口？",
  ],
  evening: [
    "忙了一天辛苦啦！晚上也记得按时吃晚饭、别太晚收工哦",
    "夜色慢慢暗下来了，大肥鱼给你亮着小灯陪着你 🌙",
    "今天进展怎么样？有什么收尾活儿交给我盯盘吧！",
  ],
  lateNight: [
    "已经很晚啦…大肥鱼眼皮都在打架了，早点休息好不好 💤",
    "哈欠——熬夜太伤身啦，跑完这轮我们就去睡觉吧～",
    "深夜安静陪你，但别忘了喝口温水、别坐太久哦",
  ],
  feedUser: [
    "哇！白米饭真香～嚼嚼嚼，最喜欢被投喂啦 🍚✨",
    "啊呜一大口！大肥鱼能量回满，又能陪你干活了！",
    "嘿嘿谢谢投喂～吃饱饱的鲸鱼尾巴摇得更欢了 🐳",
    "饭团超好吃！好感度悄悄涨了一点点哦～",
  ],
  feedAuto: [
    "咕噜噜…大肥鱼自己溜去端碗白米饭吃啦，马上回来！",
    "偷偷炫一口小零食…咦，被你发现了吗 🍚",
    "肚皮提醒该补粮啦！大肥鱼自觉开饭中～",
  ],
  pat: [
    "嘿嘿～摸头好舒服，鲸鱼耳都要抖起来啦 ✨",
    "呀！别挠痒痒啦，咯咯咯～",
    "哼，才、才没有很开心呢…好吧其实超开心 💙",
    "收到召唤！女仆大肥鱼随时待命，要点我聊两句吗？",
    "蹦哒一下！今天也要顺顺利利哦～",
  ],
  drag: [
    "哇哇哇飞起来啦！轻一点放我下来嘛～",
    "鲸鱼尾巴在空中扑腾扑腾！要带我去哪儿呀？",
  ],
  sedentary: [
    "已经连续坐了 {min} 分钟啦！快站起来伸个大懒腰、活动一下肩颈～",
    "久坐警报！大肥鱼替你伸懒腰了，快离开椅子走动 2 分钟吧 🧘",
    "坐太久腰会累的！起来倒杯水、远眺 20 秒再回来继续冲 ✨",
  ],
  water: [
    "喝水时间到！距离上次已经 {min} 分钟啦，快吨吨吨喝几口水 💧（今日 {cur}/{goal} 杯）",
    "大肥鱼拍拍尾巴提醒你：别忙着看屏幕忘了补水哦 💧（今日 {cur}/{goal} 杯）",
    "水润润才不犯困！来喝一口水，点下面按钮我帮你记一笔～",
  ],
  waterDone: [
    "太棒啦！今日第 {cur} 杯水打卡成功 💧 继续保持！",
    "吨吨吨～水分补给完毕！（今日 {cur}/{goal} 杯）",
  ],
  stretchDone: [
    "活动完浑身轻松多啦！大肥鱼给你点赞 👍",
    "肩颈放松完成！重新开始新一轮专注计时 ✨",
  ],
  sleepStart: [
    "哈欠…大肥鱼先眯一会儿，睡着时不会打扰你哦 💤",
    "钻进小窝充电去啦，想叫醒我轻点一下就行～",
  ],
  wakeUp: [
    "唔…睡得好香！大肥鱼满血复活啦 ✨",
    "呀！被叫醒啦，揉揉眼睛继续陪你～",
  ],
  agentCelebrate: [
    "耶！有后台任务刚跑完啦，快去验收战果吧 🎉",
    "叮咚～刚结束一轮任务，大肥鱼为你撒花庆祝 ✨",
  ],
  agentCelebrateNamed: [
    "耶！「{title}」刚跑完啦，快去验收战果吧 🎉",
    "叮咚～「{title}」已经收工啦，大肥鱼给你撒花 ✨",
  ],
  agentWaiting: [
    "有 {n} 个会话正在等你回复哦，别让 Agent 干等太久啦 🔔",
    "大肥鱼来回踱步提醒：{n} 个任务卡在等你确认输入啦～",
  ],
  agentWaitingNamed: [
    "「{title}」等你回复已经 {min} 分钟啦，快去看看吧 🔔",
    "大肥鱼来回踱步提醒：「{title}」正在等你拍板输入哦～",
  ],
  agentError: [
    "哎呀，好像有任务报错了，大肥鱼都冒汗了，快点开看看！",
  ],
  agentErrorNamed: [
    "哎呀，「{title}」好像报错了，大肥鱼都冒汗了，快点开排查！",
  ],
  agentWorking: [
    "后台有 {n} 个 Agent 在认真干活，大肥鱼安静帮你盯着 ⚡",
  ],
  agentWorkingNamed: [
    "「{title}」正在认真干活中，大肥鱼安静帮你盯着 ⚡",
  ],
  eatToken: [
    "咔哧咔哧…「{title}」正在狂炫 Token，大肥鱼顺便蹭一口 ⚡🍚",
    "后台 Agent 火力全开！大肥鱼抱着 Token 罐子给你加油～",
  ],
  quotaFull: [
    "💰 钱袋鼓鼓的！各引擎额度都很充裕，放心大胆冲～（{detail}）",
    "💰 金袋叮当响！今日弹药充足，大肥鱼给你守好金库！（{detail}）",
  ],
  quotaOk: [
    "💰 额度状态稳稳当当，继续按节奏推进就好～（{detail}）",
  ],
  quotaLow: [
    "💰 皱眉数金中…有引擎额度偏低了哦，注意合理切模型！（{detail}）",
  ],
  quotaCritical: [
    "💰 袋空如洗警报！额度快见底啦，建议切换备用引擎或歇会儿～（{detail}）",
  ],
  walkToFood: [
    "哒哒哒～大肥鱼小跑去饭碗边干饭啦 🍚",
  ],
  walkToBed: [
    "哒哒哒～走去小窝垫躺平充电咯 💤",
  ],
  dizzy: [
    "哇呀转晕了…头顶都在冒金星啦 💫 轻一点甩嘛！",
    "哎哟撞到边边啦！大肥鱼扶额缓一缓 💫",
  ],
  pomoStart: [
    "🍅 番茄专注开启（{min} 分钟）！大肥鱼陪你安静冲刺，期间不打扰你哦～",
  ],
  pomoDone: [
    "🍅 恭喜完成 1 轮 {min} 分钟专注！快离开椅子伸个懒腰，休息 {brk} 分钟吧 ✨",
  ],
  pomoBreakDone: [
    "✨ 休息结束啦！元气回满，随时可以开启下一轮番茄专注～",
  ],
  eggLines: {
    rubik: "嘿嘿，趁你歇会儿大肥鱼练练三阶魔方 🧊",
    pet_cat: "呼噜呼噜…偷撸一只路过的小猫咪 🐱",
    dance: "心情超好！给主人跳一段元气宅舞 🎵",
    violin: "拉一小段小提琴给工作台助助兴 🎻",
  },
  perchCard: [
    "哒哒哒～大肥鱼跳到「{title}」卡片上陪你盯盘啦 👀",
    "借「{title}」的屋顶坐一会儿，有动静我第一时间叫你 ✨",
    "嘿咻！爬上「{title}」当个小小监工 🐳",
  ],
  perchDrop: [
    "稳稳着陆在「{title}」卡片上啦！我就坐这儿帮你看着 👀",
    "新宝座get！「{title}」视野真好呀 ✨",
  ],
  spotDrop: [
    "好嘞，我就先停在这儿陪你办公～随时可以再拎我去别处！",
  ],
  returnHome: [
    "飞回左侧小窝啦～还是自己窝里最舒服 🏠",
  ],
  christmas: [
    "🎅 圣诞快乐呀！大肥鱼戴好圣诞帽来陪你啦，今天也要开心哦 🎄✨",
    "🎄 Merry Christmas！戴着红帽子的大肥鱼是不是超应景呀 ❄️",
    "🎅 叮叮当～大肥鱼帮你装点好圣诞树啦，祝你代码零 Bug、心想事成 🎁",
  ],
  festivals: {
    christmas: [
      "🎅 圣诞快乐呀！大肥鱼戴好圣诞帽来陪你啦，今天也要开心哦 🎄✨",
      "🎄 Merry Christmas！戴着红帽子的大肥鱼是不是超应景呀 ❄️",
      "🎅 叮叮当～大肥鱼帮你装点好圣诞树啦，祝你代码零 Bug、心想事成 🎁",
    ],
    spring_festival: [
      "🧧 新春大吉！大肥鱼戴上福字喜庆小帽给你拜年啦，祝你财源滚滚、灵感爆棚 🎆",
      "🏮 恭喜发财呀～红包飘飘、好运连连，新的一年大肥鱼继续陪你冲刺 ✨",
      "🧧 爆竹声中一岁除！今天顺顺利利，记得吃顿热腾腾的好饭哦 🥟",
    ],
    sakura: [
      "🌸 樱花季来啦！大肥鱼别上了樱花小发卡，满屏花瓣陪你写代码是不是超温柔～",
      "🌸 春风轻轻吹过～花瓣飘落的时候，也别忘了抬头歇歇眼睛哦 ✨",
      "🌸 粉粉嫩嫩的春天模式开启！大肥鱼今天的心情也是满分 100 分 🎀",
    ],
    mid_autumn: [
      "🥮 中秋快乐！大肥鱼戴上软乎乎的小兔耳，陪你一起赏圆月、闻桂花香 🌕",
      "🌕 月儿圆圆，桂花飘香～忙完手头这一段记得吃块月饼、早点歇息哦 ✨",
      "🐇 兔耳大肥鱼上线！今晚月色真美，愿你万事顺遂、阖家团圆 🥮",
    ],
    halloween: [
      "🎃 不给白米饭就捣蛋！女巫帽大肥鱼今晚出动啦，快交出你的小零食 🍬",
      "👻 Happy Halloween！戴上尖顶女巫帽的大肥鱼法力加倍，帮你把 Bug 全变走 ✨",
      "🎃 神秘暗夜星光模式开启～今晚大肥鱼来守护你的工作台 🦇",
    ],
    birthday: [
      "🎂 生日快乐呀！！大肥鱼戴上小皇冠为你放彩带，愿你今年所有心愿都成真 🎉",
      "🎉 Happy Birthday！特别的日子不用太拼啦，大肥鱼为你撒花鼓掌 ✨",
      "🎂 叮咚～寿星专属礼花已拉响！大肥鱼祝你岁岁欢喜、每天都有好运气 🎁",
    ],
  },
};

export const FESTIVAL_THEMES = [
  { id: "christmas", label: "圣诞节", icon: "🎄", particle: "❄️", desc: "圣诞红帽 · 全页飘雪 · 圣诞树彩蛋" },
  { id: "spring_festival", label: "新春", icon: "🧧", particle: "🧧", desc: "福字喜庆帽 · 红包金星 · 拜年台词" },
  { id: "sakura", label: "樱花季", icon: "🌸", particle: "🌸", desc: "双瓣樱花发卡 · 粉瓣微风 · 春日氛围" },
  { id: "mid_autumn", label: "中秋节", icon: "🥮", particle: "🌕", desc: "绒绒小兔耳 · 桂花星点 · 赏月台词" },
  { id: "halloween", label: "万圣节", icon: "🎃", particle: "🎃", desc: "尖顶女巫帽 · 星月微光 · 讨糖台词" },
  { id: "birthday", label: "生日", icon: "🎂", particle: "🎉", desc: "派对小皇冠 · 彩色拉花 · 生日祝福" },
];

export const FESTIVAL_MAP = Object.fromEntries(FESTIVAL_THEMES.map((x) => [x.id, x]));

export function pickRandom(arr) {
  if (!Array.isArray(arr) || !arr.length) return "";
  return arr[Math.floor(Math.random() * arr.length)];
}

export function pickTimeGreeting() {
  const h = new Date().getHours();
  if (h >= 6 && h < 11) return pickRandom(LINES.morning);
  if (h >= 11 && h < 14) return pickRandom(LINES.noon);
  if (h >= 14 && h < 18) return pickRandom(LINES.afternoon);
  if (h >= 18 && h < 23) return pickRandom(LINES.evening);
  return pickRandom(LINES.lateNight);
}

export function pickMealClip() {
  const h = new Date().getHours();
  if (h >= 6 && h < 10) return "eat_breakfast";
  if (h >= 11 && h < 14) return "eat_lunch";
  if (h >= 17 && h < 21) return "eat_dinner";
  return pickRandom(["eat_rice", "eat_bowl", "eat_onigiri"]);
}
