import { configDoctorReport } from '../lib/config.js';
import { printJson } from '../lib/args.js';

export const doctorCommand = async () => {
  const report = configDoctorReport();
  printJson({
    action: 'doctor',
    ...report,
  });
  if (report.status !== 'ok') {
    return 1;
  }
  return 0;
};
