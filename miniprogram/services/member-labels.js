function labelFor(member) {
  if (member && member.is_current) return "我"
  const nickname = String(member && member.nickname || "").trim()
  return nickname || "同行人"
}

function tripLabel(member) {
  const nickname = String(member && member.nickname || "").trim()
  if (nickname) return nickname
  return member && member.is_current ? "我" : "同行人"
}

function memberChoices(members) {
  return (members || []).map((member) => ({ id: String(member.id), label: labelFor(member), placeholder: !!member.is_placeholder }))
}

function tripMemberChoices(members) {
  return (members || []).map((member) => ({
    id: String(member.id),
    label: tripLabel(member),
    nickname: String(member && member.nickname || "").trim(),
    isCurrent: !!(member && member.is_current),
    placeholder: !!(member && member.is_placeholder),
  }))
}

function memberLabelMap(members) {
  return Object.fromEntries(memberChoices(members).map((member) => [member.id, member.label]))
}

function memberLabel(options, id) {
  const member = (options || []).find((option) => option.id === id)
  return member ? member.label : "同行人"
}

// The nickname saved on 「我的」: the default for a new trip.
function profileNickname() {
  try { return String(wx.getStorageSync("profileNickname") || "").trim() } catch (_) { return "" }
}

// True when someone else on the trip already goes by this name.
function nameTaken(name, others) {
  const wanted = String(name || "").trim()
  return !!wanted && (others || []).some((other) => String(other || "").trim() === wanted)
}

const NICKNAME_NOT_SAVED = "昵称没有保存，可在管理里修改"

module.exports = { profileNickname, nameTaken, NICKNAME_NOT_SAVED, memberChoices, tripMemberChoices, memberLabel, memberLabelMap }
