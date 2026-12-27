import { Fragment, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useApp } from '../store/AppStore';
import { Avatar, Button, EmptyState, Icon, Label, PageHeader, Progress } from '../ui/kit';
import { ConfirmDialog, Modal } from '../ui/overlays';
import { clockTime, timeAgo, tintFor, uid } from '../lib/util';
import type { StepKind, WorkflowStep } from '../lib/types';

const KINDS: Array<{ value: StepKind; label: string; hint: string }> = [
  { value: 'agent', label: 'Agent step', hint: 'An agent thinks or works' },
  { value: 'checkoff', label: 'Tick off project task', hint: 'Completes the next open task' },
  { value: 'memory', label: 'Save to memory', hint: 'Writes the outcome to the vault' },
];

const kindShort = (kind: StepKind) => (kind === 'checkoff' ? 'Tick off' : kind === 'memory' ? 'Save memory' : 'Agent');

function StepCard({
  step,
  index,
  total,
  agent,
  state,
  onMove,
  onRemove,
}: {
  step: WorkflowStep;
  index: number;
  total: number;
  agent?: { id: string; name: string };
  state: 'idle' | 'active' | 'done';
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const tint = agent ? tintFor(agent.name) : 'var(--accent)';
  const active = state === 'active';
  const done = state === 'done';
  return (
    <div
      className="relative w-[176px] shrink-0 rounded-[12px] border p-3 transition-all"
      style={{
        borderColor: active ? `color-mix(in srgb, ${tint} 60%, transparent)` : done ? 'var(--line-strong)' : 'var(--line)',
        background: active ? `color-mix(in srgb, ${tint} 8%, var(--panel))` : 'var(--panel)',
        boxShadow: active ? `0 0 24px -8px ${tint}` : 'none',
      }}
    >
      <div className="flex items-center gap-1.5">
        <span className="mono text-[9.5px] text-[var(--faint)]">{String(index + 1).padStart(2, '0')}</span>
        <span className="label !text-[9px]">{kindShort(step.kind)}</span>
        {done && <Icon name="check" size={11} className="ml-auto text-[var(--accent)]" />}
        {active && <span className="pulse-ring ml-auto h-[6px] w-[6px] rounded-full" style={{ background: tint }} />}
      </div>
      <div className="mt-2 flex items-center gap-2">
        {agent ? (
          <Avatar agent={agent} size={22} />
        ) : (
          <span className="h-[22px] w-[22px] rounded-full border" style={{ borderColor: 'var(--line)' }} />
        )}
        <span className="truncate text-[11.5px]">{agent?.name || 'Any agent'}</span>
      </div>
      <div className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-[var(--dim)]">{step.label}</div>
      <div className="mt-2 flex items-center gap-0.5 border-t pt-1.5" style={{ borderColor: 'var(--line)' }}>
        <button
          onClick={() => onMove(-1)}
          disabled={index === 0}
          className="rounded p-1 text-[var(--faint)] hover:text-[var(--ink)] disabled:opacity-30"
          aria-label="Move step left"
        >
          <Icon name="chevronLeft" size={12} />
        </button>
        <button
          onClick={() => onMove(1)}
          disabled={index === total - 1}
          className="rounded p-1 text-[var(--faint)] hover:text-[var(--ink)] disabled:opacity-30"
          aria-label="Move step right"
        >
          <Icon name="chevronRight" size={12} />
        </button>
        <button
          onClick={onRemove}
          className="ml-auto rounded p-1 text-[var(--faint)] hover:text-[var(--bad)]"
          aria-label="Remove step"
        >
          <Icon name="trash" size={12} />
        </button>
      </div>
    </div>
  );
}

function AddStepDialog({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (step: WorkflowStep) => void;
}) {
  const { state } = useApp();
  const [kind, setKind] = useState<StepKind>('agent');
  const [agentId, setAgentId] = useState(state.agents[0]?.id);
  const [label, setLabel] = useState('');

  useEffect(() => {
    if (!open) return;
    setKind('agent');
    setAgentId(state.agents[0]?.id);
    setLabel('');
  }, [open, state.agents]);

  const placeholder = kind === 'agent' ? 'Critique the draft' : kind === 'checkoff' ? 'Complete the next open task' : 'Save the outcome';

  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker="Add a step"
      title="What happens next in the chain?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onAdd({ id: uid('step'), kind, agentId, label: label.trim() || placeholder });
              onClose();
            }}
          >
            Add step
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div>
          <Label className="mb-1.5">Kind</Label>
          <div className="space-y-1.5">
            {KINDS.map((option) => (
              <button
                onClick={() => setKind(option.value)}
                className="flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2 text-left"
                style={{
                  borderColor: kind === option.value ? 'color-mix(in srgb, var(--accent) 50%, transparent)' : 'var(--line)',
                  background: kind === option.value ? 'color-mix(in srgb, var(--accent) 7%, transparent)' : 'transparent',
                }}
                key={option.value}
              >
                <span
                  className="h-[6px] w-[6px] rounded-full"
                  style={{ background: kind === option.value ? 'var(--accent)' : 'var(--faint)' }}
                />
                <span className="flex-1">
                  <span className="block text-[12.5px]">{option.label}</span>
                  <span className="block text-[10.5px] text-[var(--faint)]">{option.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <Label className="mb-1.5">Agent</Label>
          <select className="field" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
            {state.agents.map((agent) => (
              <option value={agent.id} key={agent.id}>
                {agent.name} — {agent.role}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label className="mb-1.5">Label</Label>
          <input className="field" value={label} onChange={(event) => setLabel(event.target.value)} placeholder={placeholder} />
        </div>
      </div>
    </Modal>
  );
}

function NewWorkflowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { actions } = useApp();
  const [name, setName] = useState('');
  useEffect(() => {
    if (open) setName('');
  }, [open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      kicker="New workflow"
      title="Name the pipeline"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim()}
            onClick={() => {
              actions.saveWorkflow({
                id: uid('wf'),
                name: name.trim(),
                template: false,
                steps: [],
                updatedAt: new Date().toISOString(),
              });
              onClose();
            }}
          >
            Create
          </Button>
        </>
      }
    >
      <input
        className="field"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Research, critique, ship"
        autoFocus
      />
    </Modal>
  );
}

export function WorkflowsPage() {
  const { state, actions, runtime } = useApp();
  const [selected, setSelected] = useState(state.workflows[0]?.id);
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!state.workflows.find((workflow) => workflow.id === selected)) setSelected(state.workflows[0]?.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.workflows.length]);

  const workflow = state.workflows.find((candidate) => candidate.id === selected);
  const run = runtime.workflow && runtime.workflow.id === workflow?.id ? runtime.workflow : null;
  const templates = state.workflows.filter((candidate) => candidate.template);

  return (
    <div className="space-y-4">
      <PageHeader
        kicker="Workflows and handoffs"
        title="Chain the agents, then watch it run."
        action={
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setCreating(true)} icon="plus">
              New workflow
            </Button>
          </div>
        }
      />
      {templates.length > 0 && (
        <div className="card p-3.5">
          <Label className="mb-2">Saved templates</Label>
          <div className="flex flex-wrap gap-1.5">
            {templates.map((template) => (
              <button
                onClick={() => setSelected(template.id)}
                className="rounded-[9px] border px-2.5 py-1.5 text-left transition-colors"
                style={{
                  borderColor:
                    selected === template.id ? 'color-mix(in srgb, var(--accent) 50%, transparent)' : 'var(--line)',
                  background: selected === template.id ? 'color-mix(in srgb, var(--accent) 7%, transparent)' : 'transparent',
                }}
                key={template.id}
              >
                <div className="text-[12px]">{template.name}</div>
                <div className="text-[10px] text-[var(--faint)]">{template.steps.length} steps</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {workflow ? (
        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--line)' }}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em]">{workflow.name}</h2>
                {workflow.template && <span className="chip !h-[18px] !text-[9.5px]">template</span>}
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--faint)]">
                {workflow.steps.length} steps · edited {timeAgo(workflow.updatedAt)}
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => actions.duplicateWorkflow(workflow.id)} icon="copy">
              <span className="hidden sm:inline">Duplicate</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                actions.updateWorkflow(workflow.id, { template: !workflow.template, updatedAt: new Date().toISOString() });
                actions.toast(workflow.template ? 'Removed from templates' : 'Saved as template', workflow.name, 'accent');
              }}
            >
              {workflow.template ? 'Unsave' : 'Save as template'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label="Delete workflow">
              <Icon name="trash" size={14} />
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => actions.runWorkflow(workflow.id)}
              disabled={!workflow.steps.length || run?.running}
            >
              {run?.running ? 'Running…' : 'Run simulation'}
            </Button>
          </div>

          <div className="overflow-x-auto px-4 py-4">
            <div className="flex min-w-max items-stretch gap-0">
              {workflow.steps.map((step, index) => {
                const agent = state.agents.find((candidate) => candidate.id === step.agentId);
                const stepState = run
                  ? index < run.stepIndex
                    ? 'done'
                    : index === run.stepIndex
                      ? run.running
                        ? 'active'
                        : 'done'
                      : 'idle'
                  : 'idle';
                return (
                  <Fragment key={step.id}>
                    <StepCard
                      step={step}
                      index={index}
                      total={workflow.steps.length}
                      agent={agent}
                      state={stepState}
                      onMove={(delta) => actions.moveStep(workflow.id, step.id, delta)}
                      onRemove={() => actions.removeStep(workflow.id, step.id)}
                    />
                    {index < workflow.steps.length - 1 && (
                      <div className="flex w-[42px] shrink-0 items-center justify-center">
                        <svg width="42" height="16" viewBox="0 0 42 16">
                          <line
                            x1="2"
                            y1="8"
                            x2="34"
                            y2="8"
                            stroke={run && index < run.stepIndex ? 'var(--accent)' : 'var(--line-strong)'}
                            strokeWidth="1.4"
                            className={run?.running && index === run.stepIndex ? 'dash' : ''}
                          />
                          <path
                            d="M33 4l5 4-5 4"
                            fill="none"
                            stroke={run && index < run.stepIndex ? 'var(--accent)' : 'var(--line-strong)'}
                            strokeWidth="1.4"
                            strokeLinecap="round"
                          />
                        </svg>
                      </div>
                    )}
                  </Fragment>
                );
              })}
              <div className="flex w-[120px] shrink-0 items-center">
                <button
                  onClick={() => setAdding(true)}
                  className="flex h-[92px] w-full flex-col items-center justify-center gap-1 rounded-[12px] border border-dashed text-[var(--faint)] transition-colors hover:text-[var(--ink)]"
                  style={{ borderColor: 'var(--line)' }}
                >
                  <Icon name="plus" size={15} />
                  <span className="text-[11px]">Add step</span>
                </button>
              </div>
            </div>
          </div>

          <div className="border-t px-4 py-3" style={{ borderColor: 'var(--line)' }}>
            <div className="flex items-center justify-between">
              <Label>Run log</Label>
              <span className="mono num text-[10.5px] text-[var(--faint)]">
                {run ? `${Math.max(0, run.stepIndex + 1)}/${workflow.steps.length}` : `0/${workflow.steps.length}`}
              </span>
            </div>
            <div className="mt-2">
              <Progress
                value={
                  run
                    ? (Math.max(0, run.stepIndex + (run.running ? 0 : 1)) / Math.max(workflow.steps.length, 1)) * 100
                    : 0
                }
                height={4}
              />
            </div>
            <div className="mt-2.5 max-h-[160px] space-y-1 overflow-y-auto">
              {!run?.log.length && (
                <div className="text-[11.5px] text-[var(--faint)]">
                  Nothing has run yet. Press Run simulation and each step lights up in order.
                </div>
              )}
              {run?.log.map((entry) => (
                <motion.div
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="flex items-start gap-2 text-[11.5px]"
                  key={entry.id}
                >
                  <span className="mono text-[10px] text-[var(--faint)]">{clockTime(entry.ts)}</span>
                  <span className="text-[var(--dim)]">{entry.text}</span>
                </motion.div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <EmptyState
          icon="workflows"
          title="No workflows yet"
          body="A workflow is a chain: research, critique, build, tick a task, save the outcome."
          action={
            <Button variant="primary" onClick={() => setCreating(true)}>
              Create one
            </Button>
          }
        />
      )}

      <AddStepDialog open={adding} onClose={() => setAdding(false)} onAdd={(step) => workflow && actions.addStep(workflow.id, step)} />
      <NewWorkflowDialog open={creating} onClose={() => setCreating(false)} />
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => workflow && actions.deleteWorkflow(workflow.id)}
        title={`Delete ${workflow?.name}?`}
        body="The chain goes. Tasks it already ticked stay ticked."
      />
    </div>
  );
}
