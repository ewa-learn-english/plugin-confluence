import { configDoctorReport } from '../lib/config.js';
import { printJson } from '../lib/args.js';

export const doctorCommand = async () => {
  printJson({
    action: 'doctor',
    ...configDoctorReport(),
  });
};
