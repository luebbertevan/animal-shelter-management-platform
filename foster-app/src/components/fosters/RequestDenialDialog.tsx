import RequestDecisionDialog, { type DecisionProps } from "./RequestDecisionDialog";

export default function RequestDenialDialog(props: DecisionProps) {
	return <RequestDecisionDialog {...props} approve={false}
		explanation="This closes only this request. Other households can still be considered. Your message is added to the denial notice in chat." />;
}
