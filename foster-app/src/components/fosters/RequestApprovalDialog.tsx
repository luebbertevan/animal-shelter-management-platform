import RequestDecisionDialog, { type DecisionProps } from "./RequestDecisionDialog";

export default function RequestApprovalDialog(props: DecisionProps) {
	return <RequestDecisionDialog {...props} approve
		explanation="This assigns the placement to this home and closes all other requests for it. Each household gets a separate chat notice. Only the selected home sees your message." />;
}
