import RequestDecisionDialog, { type DecisionProps } from "./RequestDecisionDialog";

export default function RequestApprovalDialog(props: DecisionProps) {
	return <RequestDecisionDialog {...props} approve
		explanation="This assigns the placement to the foster. Your message replaces the default assignment notice in chat." />;
}
