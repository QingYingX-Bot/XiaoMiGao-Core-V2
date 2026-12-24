import moment from 'moment'
/** Legacy keys are a compatibility contract; native delivery metrics live in RuntimeContext. */
export function countDeltas(e: any, type: string, msg: any, countTypes = false, receivedAt = Date.now()) {
  const result = new Map<string, number>()
  const add = (key: string, value = 1) => result.set(key, (result.get(key) ?? 0) + value)
    const items: Array<[string, number]> = [[`${type}:msg`, 1]]
    if (countTypes)
      for (const i of Array.isArray(msg) ? msg : [msg]) items.push([`${type}:${i?.type || 'text'}`, 1])

    const now = moment(receivedAt)
    const stamps = [now.format('YYYY:MM:DD'), now.format('YYYY:MM'), now.format('YYYY'), 'total']
    for (const [kind, value] of items)
      for (const stamp of stamps) {
        add(`Yz:count:${kind}:total:${stamp}`, value)
        if (e.self_id) add(`Yz:count:${kind}:bot:${e.self_id}:${stamp}`, value)
        if (e.user_id) add(`Yz:count:${kind}:user:${e.user_id}:${stamp}`, value)
        if (e.group_id) add(`Yz:count:${kind}:group:${e.group_id}:${stamp}`, value)
      }

  return result
}
