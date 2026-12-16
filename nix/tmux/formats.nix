{ pkgs }:
let
  tmux-status-branch = pkgs.writeShellScriptBin "_tmux_status-branch" (
    builtins.readFile ./status-branch.sh
  );
  statusBranch = "${tmux-status-branch}/bin/_tmux_status-branch";
in
rec {
  windowStateStyle = "#{?#{==:#{@review_state},failed},#[fg=colour1],#{?#{==:#{@review_state},running},#[fg=colour3],#{?#{==:#{@review_state},ok},#[fg=colour2],#{?#{==:#{@pi_state},blocked},#[fg=colour1],#{?#{==:#{@pi_state},working},#[fg=colour3],#{?@pi_unseen,#[fg=colour2],}}}}}}";

  piMark = "#{?#{==:#{@pi_state},working},#[fg=colour3]●#[fg=default] ,#{?#{==:#{@pi_state},blocked},#[fg=colour1]✖#[fg=default] ,#{?@pi_unseen,#[fg=colour2]●#[fg=default] ,○ }}}";
  piLabel = "#{?@pi_task,#{@pi_task},#{?@pi_context,#{s|.*/||:@pi_context},#W}}";
  stationLabel = "#[fg=colour4#,nodim#,bold]◉#[default] #W";
  windowLabel = " #{?@pi_state,${piMark}${piLabel},#{?#{==:#W,station},${stationLabel},#I: #W}} ";

  ctxPart = "#{?@pi_context,#[fg=colour7]#{s|[^/]*$||:@pi_context}#[fg=colour15]#{s|.*/||:@pi_context}#[default] ,}";
  gitPart = "#[align=left]#(${statusBranch} #{?@pi_workdir,#{q:@pi_workdir},#{q:pane_current_path}})";
  cuePart = "#{?@pi_context,#[align=right]${ctxPart}}";
  detailRow = "${gitPart}${cuePart}";
}
