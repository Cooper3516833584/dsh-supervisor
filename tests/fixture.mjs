export const name = 'dsh-supervisor-fixture'
export const inject = ['agents', 'llm', 'userQuestions']
export function apply(ctx) {
  const model = {
    provider: 'offline-probe',
    id: 'mock',
    name: 'Fixture',
    context: { contextWindow: 128000 },
    defaultMaxTokens: 4096,
  }
  async function* stream(opts) {
    const agent = ctx.agents.get(process.env.DSH_SUPERVISOR_SESSION)
    const text = opts.messages
      .filter((x) => x.role === 'user' && x.source?.kind === 'user')
      .at(-1)
      ?.content.map((x) => x.text)
      .join('')
    if (text?.includes('ASK_FIRST')) {
      const response = await ctx.userQuestions.ask({
        agent,
        signal: opts.signal,
        questions: [
          { id: 'color', question: 'Which color?', options: [{ label: 'blue' }, { label: 'red' }] },
        ],
      })
      if (!JSON.stringify(response).includes('blue')) throw Error('Answer missing')
    }
    yield { type: 'text-delta', index: 0, text: 'Fixture complete.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  ctx.llm.registerAdapter([model.provider], {
    providerInfo: (id) => ({ id, name: 'Local' }),
    providerRetryPolicy: () => undefined,
    resolveModel: async () => model,
    listModels: async () => [model],
    prepareCall: async () => ({ model, stream }),
  })
}
