import { EventEmitter } from 'events';
import type { Response } from 'express';

export interface WorkflowEventPayload {
  packageId: string;
  timestamp: string;
  type:
    | 'stage_change'
    | 'agent_status'
    | 'metrics_update'
    | 'a2a_interaction'
    | 'n8n_node'
    | 'log'
    | 'completed'
    | 'error';
  data: Record<string, unknown>;
}

class WorkflowEventBus extends EventEmitter {
  private clients = new Map<string, Set<Response>>();

  subscribe(packageId: string, res: Response): () => void {
    let set = this.clients.get(packageId);
    if (!set) {
      set = new Set();
      this.clients.set(packageId, set);
    }
    set.add(res);

    return () => {
      const current = this.clients.get(packageId);
      if (current) {
        current.delete(res);
        if (current.size === 0) {
          this.clients.delete(packageId);
        }
      }
    };
  }

  publish(event: WorkflowEventPayload): void {
    this.emit('workflow_event', event);
    const set = this.clients.get(event.packageId);
    if (!set || set.size === 0) return;

    const serialized = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of set) {
      try {
        res.write(serialized);
      } catch {
        set.delete(res);
      }
    }
  }
}

export const workflowBus = new WorkflowEventBus();
