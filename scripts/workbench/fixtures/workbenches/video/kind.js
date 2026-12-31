// 测试用的最小 kind：真正的剪辑工作台（OpenFilm）在 qiao-workbench 仓库。
export function create() {
  return {
    id: "video",
    status: () => ({ ok: true }),
    setup: () => true,
    open: async ({ folder }) => ({ projectId: "P", url: `http://127.0.0.1:1/open?to=${encodeURIComponent(folder)}` }),
    augmentSkill: (skill) => skill,
  };
}
