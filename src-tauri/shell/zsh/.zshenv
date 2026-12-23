# Ami Terminal starts zsh with ZDOTDIR set to this folder. This gives zsh back its own setting, so
# the user's files load as always, and waits for the first prompt to add the marks.
if (( ${+AMI_ZDOTDIR} )); then export ZDOTDIR=$AMI_ZDOTDIR; else unset ZDOTDIR; fi
unset AMI_ZDOTDIR
_ami_file=${${(%):-%x}:A:h}/ami.zsh
[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && source ${ZDOTDIR:-$HOME}/.zshenv
if [[ -o interactive ]]; then
  _ami_start() {
    local code=$?
    emulate -L zsh # the user's options could change what an array means
    precmd_functions=(${precmd_functions:#_ami_start})
    source $_ami_file && _ami_precmd $code
    unset _ami_file
    unfunction _ami_start
  }
  precmd_functions+=(_ami_start)
fi
