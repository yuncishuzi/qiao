// A group's folder is its project, for the Main Bot. Upstream update_group changes the
// folder of any group at once; the members' conversations there then go on in a fresh
// part with a handoff note, so a group that worked on one project carries it into the
// next. Users who keep one group per kind of work ("the dev group") and point it at
// the next project mix the two, and the next project would rather start in a group of
// its own. Here a Main Bot that moves a group with a conversation to another folder
// asks the user first: update_group answers with what to ask, and changes the folder
// only once called again with same_project: true. For a new project the Main Bot makes
// a new group with the same members instead. The Bot page asks the same when the user
// changes such a group's folder in its settings (dsh-qiao-bot).
export const SAME_PROJECT_PARAM = {
  type: 'boolean',
  description: 'With work_dir, on a group that already has a conversation: true only when the user said this is the same work moved to another folder, not a new project',
}

// A group has a conversation once the user wrote there or more than the admin's
// greeting was said, so a group just made is set up without a question.
export const talkedIn = log => (log ?? []).some(line => line.who === 'User') || (log ?? []).filter(line => line.kind === undefined).length > 1

export function install(rt) {
  // The rooms view (channel.js) says which groups have one, for the settings page.
  rt.qiaoTalked = talkedIn
  // update_group (tools.js): the answer that holds the change back, or undefined to go on.
  rt.qiaoFolderSwitch = async (room, args) => {
    if (args.same_project === true || !talkedIn(room.log)) return undefined
    let next
    try {
      next = await rt.cleanWorkDir(args.work_dir)
    } catch {
      return undefined
    }
    const current = room.workDir ?? rt.teamFolder()
    const wanted = next ?? rt.teamFolder()
    if (wanted === current) return undefined
    const where = next ?? 'the team workspace'
    return `Not changed yet: "${room.name}" already has a conversation, and its members would go on in ${where} with a summary of it, so the work it did would mix into what comes next. Ask the user first whether this is a new project or the same work in another folder. For a new project, suggest a new group with the same members, named after the project: when they agree, call create_group with them (and this group's notice if it still fits), then update_group on the new group with this work_dir, and leave "${room.name}" as it is. Only when they say it is the same work, call update_group again with this work_dir and same_project: true.`
  }
}
