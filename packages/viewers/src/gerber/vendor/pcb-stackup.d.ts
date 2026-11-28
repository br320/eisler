interface InputLayer {
	filename: string;
	gerber: string;
	type: string;
	side: string;
}
interface Face {
	svg: string;
	width: number;
	height: number;
	units: string;
}
interface Stackup {
	top: Face;
	bottom: Face;
}
interface StackupOptions {
	id?: string;
	useOutline?: boolean;
	color?: Record<string, string>;
}
declare const pcbStackup: (layers: InputLayer[], options?: StackupOptions) => Promise<Stackup>;
export default pcbStackup;
