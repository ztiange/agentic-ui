// @ts-check
/**
 * 样例域「工单」的界面登记。
 *
 * 它的存在只为证伪契约：一个与报销毫无关系的域，能不能只靠「登记 + 适配器」接入框架，
 * 而不需要改框架一行代码。所以这里故意做了几件 RMB 实例里没有的事：
 *
 * - 任务 id 是 `triage:T-1001` 这种**不透明字符串**，不是自增整数；
 * - 任务 id 与对象 id 不同（任务 `triage:T-1001` 办理对象是 `ticket T-1001`）；
 * - 草稿里有数组、对象数组、枚举与格式约束（`^E\d{4}$`）；
 * - 有一面只导航不收草稿（`ticket.board` / `ticket.detail`）。
 *
 * 登记的字段声明同时被两处复用：草稿按 `partial` 清洗，落锤材料按 `whole` 校验。
 * 同一个声明、两种语义 —— 声明只写一次。
 */

/** 工单分诊任务的任务类型。 */
export const TICKET_TASK_TYPE = 'ticket.triage'
/** 工单对象类型。 */
export const TICKET_OBJECT_TYPE = 'ticket'

/**
 * 分诊草稿 / 分诊材料的字段声明（两面共用一份）。
 * @type {import('../../../src/registry.mjs').FieldSpec[]}
 */
export const TRIAGE_FIELDS = [
  {
    name: 'action',
    type: 'string',
    description: '分诊结论：受理 / 驳回 / 转派',
    required: true,
    enum: ['accept', 'reject', 'reassign'],
  },
  { name: 'note', type: 'string', description: '给受理人的说明', maxLength: 200 },
  { name: 'assignee', type: 'string', description: '转派给谁（工号，如 E1002）', pattern: '^E\\d{4}$' },
]

/**
 * 标签草稿 / 标签材料的字段声明。
 * @type {import('../../../src/registry.mjs').FieldSpec[]}
 */
export const LABEL_FIELDS = [
  {
    name: 'labels',
    type: 'array',
    description: '标签',
    items: { name: 'label', type: 'string', description: '标签名', maxLength: 20 },
  },
  { name: 'priority', type: 'string', description: '优先级', enum: ['low', 'normal', 'high'] },
  {
    name: 'watchers',
    type: 'array',
    description: '关注人',
    items: {
      name: 'watcher',
      type: 'object',
      description: '一位关注人',
      fields: [
        { name: 'employeeId', type: 'string', description: '工号', required: true, pattern: '^E\\d{4}$' },
        { name: 'notify', type: 'boolean', description: '是否推送通知' },
      ],
    },
  },
]

/**
 * 样例域登记的四个面。
 * @type {import('../../../src/registry.mjs').Surface[]}
 */
export const SURFACES = [
  {
    id: 'ticket.triage',
    title: '工单分诊',
    intent: '把一条待分诊工单转给用户，由他决定受理、驳回还是转派。',
    kind: 'panel',
    scope: 'task',
    appliesTo: { taskTypes: [TICKET_TASK_TYPE], objectTypes: [TICKET_OBJECT_TYPE] },
    params: [],
    draft: { fields: TRIAGE_FIELDS, required: ['action'] },
    lands: '用户在分诊面板里核对后按「提交分诊」才落库',
  },
  {
    id: 'ticket.board',
    title: '工单看板',
    intent: '打开工单看板，看当前积压。',
    kind: 'view',
    scope: 'page',
    params: [
      { name: 'page', type: 'integer', description: '第几页' },
      { name: 'size', type: 'integer', description: '每页几条' },
    ],
    draft: null,
    lands: '看板只读，没有落锤动作',
  },
  {
    id: 'ticket.detail',
    title: '工单详情',
    intent: '打开某一条工单的详情页。',
    kind: 'view',
    scope: 'object',
    appliesTo: { objectTypes: [TICKET_OBJECT_TYPE] },
    params: [
      { name: 'ticketId', type: 'string', description: '工单号（如 T-1001）', required: true, pattern: '^T-\\d+$' },
    ],
    draft: null,
    lands: '详情页只读，没有落锤动作',
  },
  {
    id: 'ticket.labels',
    title: '工单标签与关注人',
    intent: '把已知标签、优先级与关注人作为草稿推给标签表单。',
    kind: 'form',
    scope: 'task',
    appliesTo: { taskTypes: [TICKET_TASK_TYPE], objectTypes: [TICKET_OBJECT_TYPE] },
    params: [],
    draft: { fields: LABEL_FIELDS },
    lands: '用户在标签表单里核对后按「保存标签」才落库',
  },
]
