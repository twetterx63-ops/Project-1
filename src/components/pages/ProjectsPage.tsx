import { useState, useEffect } from 'react';
import { FolderKanban, Plus, Trash2, Lock } from 'lucide-react';
import { authFetch } from '../../lib/firebase';
import { formatINR, providerDisplayName } from '../../utils/format';
import { ProviderMark } from '../ui/ProviderMark';

interface ProjectRecord {
  id: number;
  name: string;
  description: string;
  ownerLabel: string;
  primaryProvider: 'openai' | 'anthropic' | 'gemini';
  monthlyBudgetInr: number;
  createdAt: string;
}

interface ProjectsPageProps {
  isAuthenticated: boolean;
  onOpenAuth: () => void;
  onNotify: (title: string, description?: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void;
  maxProjects?: number;
}

export function ProjectsPage({
  isAuthenticated,
  onOpenAuth,
  onNotify,
  maxProjects = 3,
}: ProjectsPageProps) {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [provider, setProvider] = useState<'openai' | 'anthropic' | 'gemini'>('openai');
  const [budget, setBudget] = useState('5000');
  const [submitting, setSubmitting] = useState(false);

  const loadProjects = async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/projects');
      if (!res.ok) throw new Error('Could not load projects.');
      const data = (await res.json()) as { projects: ProjectRecord[] };
      setProjects(data.projects ?? []);
    } catch (err) {
      onNotify('Failed to load projects', err instanceof Error ? err.message : undefined, 'danger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, [isAuthenticated]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      const res = await authFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          primaryProvider: provider,
          monthlyBudgetInr: Number(budget) || 0,
        }),
      });
      const data = (await res.json()) as { project?: ProjectRecord; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not create project.');
      setName('');
      setDescription('');
      setBudget('5000');
      onNotify('Project created', `Saved "${data.project?.name}" to your workspace.`, 'success');
      await loadProjects();
    } catch (err) {
      onNotify('Could not create project', err instanceof Error ? err.message : undefined, 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (project: ProjectRecord) => {
    try {
      const res = await authFetch(`/api/projects/${project.id}`, { method: 'DELETE' });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Delete failed.');
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      onNotify('Project deleted', `Removed "${project.name}" from your workspace.`, 'info');
    } catch (err) {
      onNotify('Delete failed', err instanceof Error ? err.message : undefined, 'danger');
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-white">Projects</h1>
          <p className="text-sm text-slate-400 mt-1">
            Group API usage records, budgets, and agent governance rules by project.
          </p>
        </div>
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-10 text-center space-y-4">
          <Lock className="h-8 w-8 text-blue-400 mx-auto" />
          <div>
            <h2 className="text-base font-semibold text-white">Sign in to manage projects</h2>
            <p className="text-sm text-slate-400 mt-1 max-w-md mx-auto">
              Projects are stored securely inside your private PostgreSQL workspace and isolated per
              account.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenAuth}
            className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-sm font-medium text-white transition-colors"
          >
            Sign in to continue
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-emerald-400">
            PostgreSQL persisted · {projects.length} / {maxProjects} plan quota
          </p>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1">
            Projects
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Attribute API expenditure and governance rules to specific teams or applications.
          </p>
        </div>
      </div>

      {/* Create project form */}
      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end"
      >
        <div className="md:col-span-3">
          <label htmlFor="proj-name" className="block text-xs font-medium text-slate-300 mb-1">
            Project name
          </label>
          <input
            id="proj-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Support Triage Bot"
            className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
          />
        </div>
        <div className="md:col-span-3">
          <label htmlFor="proj-desc" className="block text-xs font-medium text-slate-300 mb-1">
            Description
          </label>
          <input
            id="proj-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short workflow note"
            className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
          />
        </div>
        <div className="md:col-span-2">
          <label htmlFor="proj-prov" className="block text-xs font-medium text-slate-300 mb-1">
            Primary provider
          </label>
          <select
            id="proj-prov"
            value={provider}
            onChange={(e) => setProvider(e.target.value as typeof provider)}
            className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
        </div>
        <div className="md:col-span-2">
          <label htmlFor="proj-budget" className="block text-xs font-medium text-slate-300 mb-1">
            Budget (₹/mo)
          </label>
          <input
            id="proj-budget"
            type="number"
            min={0}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-sm font-mono tabular-nums text-white focus:border-blue-500 focus:outline-none"
          />
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-sm font-medium text-white transition-colors"
          >
            <Plus className="h-4 w-4" />
            Create
          </button>
        </div>
      </form>

      {/* List */}
      {loading ? (
        <div className="h-32 rounded-xl border border-[#1C2942] bg-[#0B1222] animate-pulse" />
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-10 text-center text-sm text-slate-400">
          No projects yet. Create your first project above to attribute usage and governance rules.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {projects.map((p) => (
            <div
              key={p.id}
              className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderKanban className="h-4 w-4 text-blue-400 shrink-0" />
                    <h2 className="text-[15px] font-semibold text-white truncate">{p.name}</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDelete(p)}
                    aria-label={`Delete ${p.name}`}
                    className="text-slate-500 hover:text-red-400 p-1 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {p.description || 'No description added.'}
                </p>
              </div>
              <div className="pt-3 border-t border-[#17233A] flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <ProviderMark id={p.primaryProvider} className="h-3.5 w-3.5" />
                  {providerDisplayName(p.primaryProvider)}
                </span>
                <span className="font-mono tabular-nums text-white">
                  Cap: {formatINR(p.monthlyBudgetInr)}/mo
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
