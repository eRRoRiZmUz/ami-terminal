# Ami Terminal starts bash with this file. First the user's own files, in the order of a login shell
# (shortcut: `shopt login_shell` is off and ~/.bash_logout isn't run, use bash -l if someone needs it).
[ -r /etc/profile ] && . /etc/profile
for __ami_file in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [ -r "$__ami_file" ]; then
    . "$__ami_file"
    break
  fi
done
unset __ami_file

# Then the marks: commands (OSC 133), the folder (OSC 7) and Ami's own OSC 7133.
# "aid" tells this shell from others that run inside it.
__ami_id=$$.$RANDOM$RANDOM
__ami_ready=
__ami_b="\\[\\e]133;B;aid=$__ami_id\\a\\]"

__ami_folder() {
  local LC_ALL=C out= c i
  for ((i = 0; i < ${#PWD}; i++)); do
    c=${PWD:i:1}
    case $c in
      [a-zA-Z0-9/._~-]) ;;
      *) printf -v c '%d' "'$c"; printf -v c '%%%02X' $((c & 255)) ;;
    esac
    out=$out$c
  done
  printf '\e]7;file://%s%s\a' "$HOSTNAME" "$out"
}

# The newest history entry: its number in __ami_number, its text in __ami_text.
__ami_newest() {
  __ami_text=$(HISTTIMEFORMAT= history 1)
  __ami_text=${__ami_text#"${__ami_text%%[0-9]*}"}
  __ami_number=${__ami_text%%[!0-9]*}
  __ami_text=${__ami_text#"$__ami_number"}
  __ami_text=${__ami_text#??}
}

# The command starts. One that isn't kept in the history has no new number: the UI then reads it
# from the screen.
__ami_started() {
  local text=
  if [ "$__ami_number" != "$__ami_last" ]; then
    text=${__ami_text//%/%25}
    text=${text//;/%3B}
    text=${text//$'\n'/%0A}
    text=";cmdline_url=${text//[[:cntrl:]]/ }"
  fi
  printf '\e]133;C;aid=%s%s%s\a' "$__ami_id" "$1" "$text"
}

# First in PROMPT_COMMAND, so that what the user's hooks print doesn't count as output.
__ami_status() {
  __ami_code=$?
  __ami_newest
  # Bash runs no DEBUG trap for a command in ( ).
  [ -n "$__ami_ready" ] && [ "$__ami_number" != "$__ami_last" ] && __ami_started ';late=1'
  __ami_ready=
  __ami_last=$__ami_number
  printf '\e]133;D;%s;aid=%s\a' "$__ami_code" "$__ami_id"
  return $__ami_code
}

# Last in PROMPT_COMMAND, after the user's hooks have made the prompt.
__ami_prompt() {
  case $PS1 in *"$__ami_b") ;; *) PS1=$PS1$__ami_b ;; esac
  printf '\e]133;A;aid=%s\a' "$__ami_id"
  __ami_folder
  __ami_ready=1
}

# Runs before every command (DEBUG trap); only the first one after a prompt counts.
__ami_command() {
  local code=$?
  case $BASH_COMMAND in __ami_*) return $code ;; esac
  [ -n "$__ami_ready" ] || return $code
  __ami_ready=
  __ami_newest
  __ami_started
  return $code
}

# Bash 5.1 and later run every element of the array.
if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501 && ${#PROMPT_COMMAND[@]} > 1)); then
  PROMPT_COMMAND=(__ami_status "${PROMPT_COMMAND[@]}" __ami_prompt)
else
  PROMPT_COMMAND=$'__ami_status\n'"${PROMPT_COMMAND-}"$'\n__ami_prompt'
fi
printf '\e]7133;%s;S;bash;%s\a' "$__ami_id" "${HISTFILE-}"
# A DEBUG trap the user already has goes on working after ours.
eval "set -- $(trap -p DEBUG)"
trap '__ami_command "$_"'"${3:+; $3}" DEBUG
set --
