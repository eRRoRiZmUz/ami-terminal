# Tells Ami Terminal where commands start and end (OSC 133), the folder (OSC 7) and what is typed at
# the prompt (OSC 7133, Ami's own). "aid" tells this shell from others that run inside it.
autoload -Uz add-zsh-hook add-zle-hook-widget
typeset -g _ami_id=$$.$RANDOM$RANDOM

_ami_folder() {
  emulate -L zsh -o extendedglob -o nomultibyte
  local MATCH MBEGIN MEND
  print -rn -- $'\e]7;file://'$HOST${PWD//(#m)[^a-zA-Z0-9\/._~-]/%${(l:2::0:)$(([##16] #MATCH))}}$'\a'
}

_ami_precmd() {
  local code=${1:-$?}
  emulate -L zsh
  print -rn -- $'\e]133;D;'$code";aid=$_ami_id"$'\a\e]133;A;aid='$_ami_id$'\a'
  _ami_folder
}

_ami_preexec() {
  emulate -L zsh
  local cmd=${1:-$3}
  cmd=${cmd//\%/%25} cmd=${cmd//;/%3B} cmd=${cmd//$'\n'/%0A} cmd=${cmd//$'\t'/%09}
  print -rn -- $'\e]133;C;aid='$_ami_id';cmdline_url='${cmd//[[:cntrl:]]/}$'\a'
}

_ami_line_init() {
  [[ $CONTEXT == start ]] && print -rn -- $'\e]133;B;aid='$_ami_id$'\a'
  _ami_line
}

# "I" with the text when the cursor is at its end and nothing else is shown there, "X" when not.
_ami_line() {
  emulate -L zsh
  local state=X
  [[ $CONTEXT == start && $KEYMAP != vicmd && -z $PREDISPLAY$POSTDISPLAY && $BUFFER != *[[:cntrl:]]* ]] &&
    (( CURSOR == $#BUFFER && ! $+functions[_zsh_autosuggest_start] )) && state="I;$BUFFER"
  print -rn -- $'\e]7133;'"$_ami_id;$state"$'\a'
}

# First, so that what the user's hooks print doesn't count as output of the command.
# (shortcut: a function that is itself named precmd still runs earlier, zsh gives no way before it)
typeset -ga precmd_functions
precmd_functions=(_ami_precmd $precmd_functions)
add-zsh-hook preexec _ami_preexec
zle -N _ami_line_init
zle -N _ami_line
add-zle-hook-widget line-init _ami_line_init
add-zle-hook-widget line-pre-redraw _ami_line
print -rn -- $'\e]7133;'"$_ami_id;S;zsh;$HISTFILE"$'\a'
