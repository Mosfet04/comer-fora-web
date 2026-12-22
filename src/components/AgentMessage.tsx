import { runningTool, type AgentMessage as AgentMessageData, type Vote } from '@/lib/chat-state'
import { extractSources } from '@/lib/sources'
import { toolLabel } from '@/lib/tool-labels'

import { ErrorNotice } from './ErrorNotice'
import { FeedbackButtons } from './FeedbackButtons'
import MarkdownRenderer from './markdown/MarkdownRenderer'
import { SourceChips } from './SourceChips'

function Status({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-neutral-500" role="status">
      <span
        aria-hidden="true"
        className="inline-block size-2 animate-pulse rounded-full bg-brand"
      />
      {label}
    </p>
  )
}

export function AgentMessage({
  message,
  onRetry,
  onVote
}: {
  message: AgentMessageData
  onRetry: (question: string) => void
  onVote: (messageId: string, runId: string, vote: Vote) => void
}) {
  const activeTool = runningTool(message)
  const streaming = message.status === 'streaming'
  const { sources, outOfBase } = extractSources(message.tools)

  return (
    <div className="max-w-[92%] rounded-2xl rounded-bl-sm border border-neutral-200 bg-white px-4 py-3 shadow-sm">
      {activeTool ? (
        <Status label={toolLabel(activeTool.name)} />
      ) : (
        streaming && !message.content && <Status label="pensando…" />
      )}

      {streaming && message.slow && !message.content && (
        <p className="mt-1 text-sm text-neutral-500">
          Iniciando o servidor. A primeira resposta pode levar até 1 minuto.
        </p>
      )}

      {message.content && <MarkdownRenderer>{message.content}</MarkdownRenderer>}

      {message.status === 'done' && (
        <>
          <SourceChips sources={sources} outOfBase={outOfBase} />
          {message.runId && (
            <FeedbackButtons
              vote={message.vote}
              onVote={(value) => onVote(message.id, message.runId as string, value)}
            />
          )}
        </>
      )}

      {message.status === 'error' && message.error && (
        <ErrorNotice error={message.error} onRetry={() => onRetry(message.question)} />
      )}
    </div>
  )
}
