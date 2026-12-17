import RequestDecisionDialog, { type DecisionProps } from "./RequestDecisionDialog";

export default function RequestDenialDialog(props: DecisionProps) {
	return <RequestDecisionDialog {...props} approve={false}
		explanation="This closes the request without assigning the placement. Your message is added to the denial notice in chat." />;
}
