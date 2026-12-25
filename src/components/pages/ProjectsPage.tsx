import { useState, useEffect } from 'react';
import {
  ChevronDown,
  FolderKanban,
  Info,
  Lock,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase';
import { formatINR, providerDisplayName } from '../../utils/format';
import { EmptyState, SkeletonBlock } from '../ui/StateViews';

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
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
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

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);
  const [customProvider, setCustomProvider] = useState<'' | 'openai' | 'anthropic' | 'gemini'>('');
  const [customBudget, setCustomBudget] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Project detail panel
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'settings'>('overview');

  const loadProjects = async () => {
    if (!isAuthenticated) return;
    setLoading(true);
    try {
      const res = await authFetch('/api/projects');
      if (!res.ok) throw new Error('Could not load projects.');
      const data = (await res.json()) as { projects: ProjectRecord[] };
      const list = data.projects ?? [];
      setProjects(list);
      setSelectedProject((prev) =>
        prev ? list.find((p) => p.id === prev.id) ?? null : null
      );
    } catch (err) {
      onNotify(
        'Failed to load projects',
        err instanceof Error ? err.message : undefined,
        'danger'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, [isAuthenticated]);

  const resetForm = () => {
    setName('');
    setDescription('');
    setShowAdvancedCreate(false);
    setCustomProvider('');
    setCustomBudget('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      // Only send optional accounting fields if the user explicitly set them in Advanced settings.
      const payload: {
        name: string;
        description?: string;
        primaryProvider?: 'openai' | 'anthropic' | 'gemini';
        monthlyBudgetInr?: number;
      } = {
        name: name.trim(),
      };
      if (description.trim()) payload.description = description.trim();
      if (customProvider) payload.primaryProvider = customProvider;
      if (customBudget.trim() !== '') {
        const parsed = Number(customBudget);
        if (Number.isFinite(parsed) && parsed >= 0) {
          payload.monthlyBudgetInr = parsed;
        }
      }

      const res = await authFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { project?: ProjectRecord; error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not create project.');

      resetForm();
      setCreateOpen(false);
      onNotify('Project created', `Saved "${data.project?.name}".`, 'success');
      await loadProjects();
    } catch (err) {
      onNotify(
        'Could not create project',
        err instanceof Error ? err.message : undefined,
        'danger'
      );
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
      setSelectedProject((prev) => (prev?.id === project.id ? null : prev));
      onNotify('Project deleted', `Removed "${project.name}".`, 'info');
    } catch (err) {
      onNotify('Delete failed', err instanceof Error ? err.message : undefined, 'danger');
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="w-full max-w-[1400px] mx-auto space-y-6 py-2">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">Projects</h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1">
            Organise your conversations, instructions and knowledge in one place.
          </p>
        </div>
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-10">
          <EmptyState
            icon={<Lock className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />}
            title="Sign in to create projects"
            description="Your projects are saved privately to your account. Sign in to create and manage personal workspaces."
            action={
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-5 py-2.5 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[14px] font-medium text-white transition-colors"
              >
                Sign in to continue
              </button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1400px] mx-auto space-y-6 py-2">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">Projects</h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1">
            Organise your conversations, instructions and knowledge in one place.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-[13px] text-[#8690A2] tabular-nums">
            {projects.length} of {maxProjects} used
          </span>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[14px] font-medium text-white transition-colors whitespace-nowrap"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Project</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <SkeletonBlock className="h-36 w-full" />
          <SkeletonBlock className="h-36 w-full" />
          <SkeletonBlock className="h-36 w-full" />
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-10">
          <EmptyState
            icon={<FolderKanban className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />}
            title="No projects yet"
            description="Create a project to keep related work organised. Only a project name is required."
            action={
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[14px] font-medium text-white transition-colors"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create your first project</span>
              </button>
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setSelectedProject(p);
                setDetailTab('overview');
              }}
              className="text-left rounded-xl border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] hover:border-[#474F5E] p-5 flex flex-col justify-between gap-4 transition-colors"
            >
              <div className="space-y-2">
                <div className="flex items-start gap-2.5">
                  <FolderKanban className="h-4 w-4 text-[#5687ED] shrink-0 mt-1" aria-hidden="true" />
                  <h2 className="text-[16px] font-semibold text-[#E8ECF3] leading-snug line-clamp-1">
                    {p.name}
                  </h2>
                </div>
                <p className="text-[13.5px] text-[#A9B1C0] leading-relaxed line-clamp-2">
                  {p.description || 'No description added yet.'}
                </p>
              </div>
              <div className="pt-3 border-t border-[#2E3440] flex items-center justify-between text-[12px] text-[#8690A2]">
                <span>
                  Created{' '}
                  {new Date(p.createdAt).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </span>
                <span className="text-[#5687ED] font-medium">Open</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* New Project Dialog */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => setCreateOpen(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="p1-new-project-title"
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-[#353B46] bg-[#20242D] p-6 shadow-2xl shadow-black/60 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="p1-new-project-title" className="text-[20px] font-semibold text-[#E8ECF3]">
                  New Project
                </h2>
                <p className="text-[13px] text-[#A9B1C0] mt-0.5">
                  Start with just a name. You can refine details later.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1.5 text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]"
                aria-label="Close dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="proj-name-input"
                  className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5"
                >
                  Project name
                </label>
                <input
                  id="proj-name-input"
                  required
                  autoFocus
                  minLength={2}
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Personal Writing, Product Research"
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2.5 text-[14px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-[#5687ED] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="proj-desc-input"
                  className="block text-[13px] font-medium text-[#E8ECF3] mb-1.5"
                >
                  Description <span className="text-[#8690A2] font-normal">(optional)</span>
                </label>
                <textarea
                  id="proj-desc-input"
                  rows={2}
                  maxLength={300}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What is this project for?"
                  className="w-full resize-none rounded-lg border border-[#353B46] bg-[#101217] px-3.5 py-2.5 text-[14px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-[#5687ED] focus:outline-none"
                />
              </div>

              <p className="text-[12.5px] text-[#8690A2] flex items-start gap-2">
                <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Project instructions and preferred target AI per project are planned for a future
                  update and are not saved yet.
                </span>
              </p>

              {/* Collapsible Advanced Project Settings for legacy API accounting fields */}
              <div className="rounded-lg border border-[#353B46] bg-[#171A21]">
                <button
                  type="button"
                  onClick={() => setShowAdvancedCreate((v) => !v)}
                  aria-expanded={showAdvancedCreate}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 text-[13px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3]"
                >
                  <span>Advanced Project Settings (optional API accounting)</span>
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showAdvancedCreate ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {showAdvancedCreate && (
                  <div className="px-3.5 pb-4 pt-2 border-t border-[#282D37] space-y-3">
                    <p className="text-[12px] text-[#8690A2] leading-relaxed">
                      Leave blank unless you track API spending by project. Current server storage
                      still assigns legacy defaults if these fields are omitted.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="proj-adv-provider"
                          className="block text-[12px] font-medium text-[#A9B1C0] mb-1"
                        >
                          API provider label
                        </label>
                        <select
                          id="proj-adv-provider"
                          value={customProvider}
                          onChange={(e) =>
                            setCustomProvider(
                              e.target.value as '' | 'openai' | 'anthropic' | 'gemini'
                            )
                          }
                          className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[13px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
                        >
                          <option value="">Not specified</option>
                          <option value="openai">OpenAI</option>
                          <option value="anthropic">Anthropic</option>
                          <option value="gemini">Gemini</option>
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="proj-adv-budget"
                          className="block text-[12px] font-medium text-[#A9B1C0] mb-1"
                        >
                          Optional API budget (₹/mo)
                        </label>
                        <input
                          id="proj-adv-budget"
                          type="number"
                          min={0}
                          value={customBudget}
                          onChange={(e) => setCustomBudget(e.target.value)}
                          placeholder="Leave blank"
                          className="w-full rounded-lg border border-[#353B46] bg-[#101217] px-3 py-2 text-[13px] tabular-nums text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-[#5687ED] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 px-4 rounded-lg border border-[#353B46] text-[13px] font-medium text-[#E8ECF3] hover:bg-[#282D38]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] disabled:opacity-50 text-[13px] font-medium text-white"
              >
                {submitting ? 'Creating...' : 'Create project'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Project Detail Modal */}
      {selectedProject && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => setSelectedProject(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="p1-project-detail-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-[#353B46] bg-[#20242D] p-6 shadow-2xl shadow-black/60 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="p1-project-detail-title"
                  className="text-[20px] font-semibold text-[#E8ECF3] truncate"
                >
                  {selectedProject.name}
                </h2>
                <p className="text-[13.5px] text-[#A9B1C0] mt-0.5">
                  {selectedProject.description || 'No description added yet.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProject(null)}
                className="rounded-lg p-1.5 text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]"
                aria-label="Close project details"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#171A21] w-fit">
              <button
                type="button"
                onClick={() => setDetailTab('overview')}
                className={`px-3 py-1.5 rounded-md text-[13px] font-medium transition-colors ${
                  detailTab === 'overview'
                    ? 'bg-[#282D38] text-[#E8ECF3]'
                    : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('settings')}
                className={`px-3 py-1.5 rounded-md text-[13px] font-medium transition-colors ${
                  detailTab === 'settings'
                    ? 'bg-[#282D38] text-[#E8ECF3]'
                    : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                }`}
              >
                Project Settings
              </button>
            </div>

            {detailTab === 'overview' ? (
              <div className="space-y-3 text-[13.5px]">
                <div className="rounded-lg bg-[#171A21] p-4 space-y-1">
                  <p className="font-medium text-[#E8ECF3]">Conversations</p>
                  <p className="text-[#8690A2]">
                    Saved project conversations are not yet available.
                  </p>
                </div>
                <div className="rounded-lg bg-[#171A21] p-4 space-y-1">
                  <p className="font-medium text-[#E8ECF3]">Project instructions</p>
                  <p className="text-[#8690A2]">
                    Custom instructions per project are not yet supported.
                  </p>
                </div>
                <div className="rounded-lg bg-[#171A21] p-4 space-y-1">
                  <p className="font-medium text-[#E8ECF3]">Knowledge Files</p>
                  <p className="text-[#8690A2]">
                    Project document storage is not yet available.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-[13.5px]">
                <div className="rounded-lg bg-[#171A21] p-4 space-y-2">
                  <p className="font-medium text-[#E8ECF3]">Legacy API accounting values</p>
                  <p className="text-[12.5px] text-[#8690A2] leading-relaxed">
                    Stored by the current project schema for optional usage attribution.
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#282D37] text-[13px]">
                    <span className="text-[#A9B1C0]">
                      Provider label: {providerDisplayName(selectedProject.primaryProvider)}
                    </span>
                    <span className="tabular-nums text-[#E8ECF3]">
                      Budget field: {formatINR(selectedProject.monthlyBudgetInr)}/mo
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#2E3440]">
                  <span className="text-[12.5px] text-[#8690A2]">
                    Permanently delete this project
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDelete(selectedProject)}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-red-500/40 text-[13px] font-medium text-red-300 hover:bg-red-950/30 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
